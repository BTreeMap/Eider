use serde::Serialize;
use sqlx::{FromRow, PgPool};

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

// total is None while more pages remain.
pub struct Page {
    pub items: Vec<Item>,
    pub total: Option<i64>,
}

// Appends only while the user has an active passkey, so a deleted user's live session adds nothing.
// An append racing a purge waits on its table lock, then finds no passkey (users::purge).
pub async fn append(pool: &PgPool, user: UserId, ciphertext: &[u8]) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO items (user_id, ciphertext)
         SELECT $1, $2 WHERE EXISTS (SELECT FROM credentials WHERE user_id = $1 AND revoked_at IS NULL)",
    )
    .bind(user.uuid())
    .bind(ciphertext)
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

#[derive(FromRow)]
struct PageRow {
    seq: Option<i64>,
    ciphertext: Option<Vec<u8>>,
    total: Option<i64>,
}

// One statement is one snapshot, so total matches the page. The count runs only on the last page;
// the left join keeps total when the page is empty.
pub async fn page(
    pool: &PgPool,
    user: UserId,
    after: i64,
    limit: i64,
) -> Result<Page, sqlx::Error> {
    let rows: Vec<PageRow> = sqlx::query_as(
        "SELECT p.seq, p.ciphertext, t.total
         FROM (SELECT CASE WHEN EXISTS (SELECT FROM items WHERE user_id = $1 AND seq > $2 OFFSET $3)
                      THEN NULL
                      ELSE (SELECT count(*) FROM items WHERE user_id = $1) END AS total) t
         LEFT JOIN (SELECT seq, ciphertext FROM items
                    WHERE user_id = $1 AND seq > $2 ORDER BY seq LIMIT $3) p ON true",
    )
    .bind(user.uuid())
    .bind(after)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    let total = rows.first().and_then(|r| r.total);
    let mut items: Vec<Item> = rows
        .into_iter()
        .filter_map(|r| {
            Some(Item {
                seq: r.seq?,
                ciphertext: r.ciphertext?,
            })
        })
        .collect();
    items.sort_unstable_by_key(|i| i.seq);
    Ok(Page { items, total })
}
