use serde::Serialize;
use sqlx::{FromRow, PgExecutor, PgPool};

use crate::auth::UserId;

// Opaque to the server: the client finds each item's identity inside the ciphertext. seq orders
// rows and stays server-side.
#[derive(Serialize)]
pub struct Item {
    #[serde(skip)]
    pub seq: i64,
    #[serde(with = "crate::b64")]
    pub ciphertext: Vec<u8>,
}

// Appends only while the user has an active passkey, so a deleted user's live session adds nothing.
// An append racing a purge waits on its table lock, then finds no passkey (users::purge).
//
// A user's rows become visible in seq order. The seq is drawn under a per-user lock held until commit,
// and PostgreSQL releases the lock only after the commit is visible, so a page that sees a row sees
// every earlier row of its user. This needs the identity sequence's CACHE 1, its default, and every
// insert into items to go through here.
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
    // The rows after the cursor in seq order, and whether more follow.
    Rows { items: Vec<Item>, more: bool },
    // The cursor's row is gone, so the database was restored from an older backup.
    Unknown,
    // The user has no active passkey.
    Inactive,
}

#[derive(FromRow)]
struct PageRow {
    active: bool,
    known: bool,
    seq: Option<i64>,
    ciphertext: Option<Vec<u8>>,
}

// One statement: the passkey check, the cursor check and the page share one snapshot. Rows commit in
// seq order (append), so rows before a cursor that exists are all there, and limit + 1 rows say
// whether more follow. A page stops at `limit` rows or once `bytes` of ciphertext came before the
// next row; the first row always fits. A cut row's ciphertext is never read.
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
