use sqlx::{PgExecutor, PgPool};

use crate::auth::UserId;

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

// `ciphertexts` in seq order. seq never leaves server: `last` goes into cursor.
#[derive(Debug, PartialEq, Eq)]
pub enum Page {
    Rows {
        ciphertexts: Vec<Vec<u8>>,
        last: i64,
        more: bool,
    },
    // Cursor's row is gone: database came back from older backup.
    Unknown,
    Inactive,
}

// One statement = one snapshot for passkey, cursor and rows. Answer is one row: each row costs sqlx about 5,000 instructions.
// MATERIALIZED: else PostgreSQL looks for passkey and cursor twice.
// `limit + 1` rows say whether more follow. First row always fits. Cut row's ciphertext is never read.
pub async fn page(
    pool: &PgPool,
    user: UserId,
    after: i64,
    limit: i64,
    bytes: i64,
) -> Result<Page, sqlx::Error> {
    type Row = (bool, bool, Option<Vec<Vec<u8>>>, Option<i64>, Option<bool>);
    let (active, known, ciphertexts, last, more): Row = sqlx::query_as(
        "WITH s AS MATERIALIZED (
             SELECT EXISTS (SELECT FROM credentials WHERE user_id = $1 AND revoked_at IS NULL) AS active,
                    $2 = 0 OR EXISTS (SELECT FROM items WHERE user_id = $1 AND seq = $2) AS known
         )
         SELECT s.active, s.known, p.* FROM s, LATERAL (
             SELECT array_agg(ciphertext ORDER BY seq) FILTER (WHERE fits), max(seq) FILTER (WHERE fits), bool_or(NOT fits)
             FROM (SELECT seq, ciphertext,
                          row_number() OVER w <= $3
                              AND sum(octet_length(ciphertext)) OVER w - octet_length(ciphertext) < $4 AS fits
                   FROM (SELECT seq, ciphertext FROM items
                         WHERE s.active AND s.known AND user_id = $1 AND seq > $2
                         ORDER BY seq LIMIT $3 + 1) l
                   WINDOW w AS (ORDER BY seq)) r) p",
    )
    .bind(user.uuid())
    .bind(after)
    .bind(limit)
    .bind(bytes)
    .fetch_one(pool)
    .await?;
    if !active {
        return Ok(Page::Inactive);
    }
    if !known {
        return Ok(Page::Unknown);
    }
    Ok(Page::Rows {
        ciphertexts: ciphertexts.unwrap_or_default(),
        last: last.unwrap_or(after),
        more: more.unwrap_or(false),
    })
}
