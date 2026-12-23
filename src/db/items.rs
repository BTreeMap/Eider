use serde::Serialize;
use sqlx::{FromRow, PgExecutor, PgPool};

use crate::auth::UserId;

// Item's identity is inside ciphertext. seq never leaves server.
#[derive(Serialize)]
pub struct Item {
    #[serde(skip)]
    pub seq: i64,
    #[serde(with = "crate::b64")]
    pub ciphertext: Vec<u8>,
}

// Needs active passkey. Append racing purge waits for its lock, then finds none.
//
// User's rows show in seq order: seq is drawn under per-user lock, held to commit. So page that sees a row
// sees all before it. Needs CACHE 1 on sequence, and every insert going through here.
pub async fn append<'e>(
    db: impl PgExecutor<'e>,
    user: UserId,
    ciphertext: &[u8],
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO items (user_id, ciphertext)
         SELECT $1, $2 FROM pg_advisory_xact_lock(uuid_hash_extended($1, 0))
         WHERE EXISTS (SELECT FROM credentials WHERE user_id = $1 AND revoked_at IS NULL)",
    )
    .bind(user.uuid())
    .bind(ciphertext)
    .execute(db)
    .await?;
    Ok(done.rows_affected() == 1)
}

pub enum Page {
    // In seq order.
    Rows { items: Vec<Item>, more: bool },
    // Cursor's row is gone: database came back from older backup.
    Unknown,
    Inactive,
}

#[derive(FromRow)]
struct PageRow {
    active: bool,
    known: bool,
    seq: Option<i64>,
    ciphertext: Option<Vec<u8>>,
}

// One statement = one snapshot for passkey, cursor and rows. `limit + 1` rows say whether more follow.
// First row always fits. Cut row's ciphertext is never read.
pub async fn page(
    pool: &PgPool,
    user: UserId,
    after: i64,
    limit: i64,
    bytes: i64,
) -> Result<Page, sqlx::Error> {
    let rows: Vec<PageRow> = sqlx::query_as(
        "SELECT s.active, s.known, p.seq, p.ciphertext
         FROM (SELECT EXISTS (SELECT FROM credentials WHERE user_id = $1 AND revoked_at IS NULL) AS active,
                      $2 = 0 OR EXISTS (SELECT FROM items WHERE user_id = $1 AND seq = $2) AS known) s
         LEFT JOIN LATERAL (
             SELECT seq, CASE WHEN n <= $3 AND before < $4 THEN ciphertext END AS ciphertext
             FROM (SELECT seq, ciphertext, row_number() OVER w AS n,
                          sum(octet_length(ciphertext)) OVER w - octet_length(ciphertext) AS before
                   FROM (SELECT seq, ciphertext FROM items
                         WHERE s.active AND s.known AND user_id = $1 AND seq > $2
                         ORDER BY seq LIMIT $3 + 1) l
                   WINDOW w AS (ORDER BY seq)) r) p ON true",
    )
    .bind(user.uuid())
    .bind(after)
    .bind(limit)
    .bind(bytes)
    .fetch_all(pool)
    .await?;
    match rows.first() {
        Some(r) if !r.active => return Ok(Page::Inactive),
        Some(r) if !r.known => return Ok(Page::Unknown),
        _ => {}
    }
    let mut fetched: Vec<(i64, Option<Vec<u8>>)> = rows
        .into_iter()
        .filter_map(|r| Some((r.seq?, r.ciphertext)))
        .collect();
    fetched.sort_unstable_by_key(|&(seq, _)| seq);
    let total = fetched.len();
    let items: Vec<Item> = fetched
        .into_iter()
        .map_while(|(seq, ciphertext)| {
            Some(Item {
                seq,
                ciphertext: ciphertext?,
            })
        })
        .collect();
    let more = items.len() < total;
    Ok(Page::Rows { items, more })
}
