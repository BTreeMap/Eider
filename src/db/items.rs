use serde::Serialize;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Serialize, FromRow)]
pub struct Item {
    pub seq: i64,
    pub item_id: Uuid,
    pub version: i32,
    #[serde(with = "crate::b64")]
    pub ciphertext: Vec<u8>,
}

pub struct Page {
    pub items: Vec<Item>,
    pub has_more: bool,
    pub total: Option<i64>,
}

pub async fn put(
    pool: &PgPool,
    user_id: Uuid,
    item_id: Uuid,
    version: i32,
    ciphertext: &[u8],
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO items (user_id, item_id, version, ciphertext)
         SELECT $1, $2, $3, $4
         WHERE (SELECT coalesce(max(version), 0) FROM items WHERE user_id = $1 AND item_id = $2) = $3 - 1
         ON CONFLICT (user_id, item_id, version) DO NOTHING
         RETURNING seq",
    )
    .bind(user_id)
    .bind(item_id)
    .bind(version)
    .bind(ciphertext)
    .fetch_optional(pool)
    .await
}

// One snapshot for page and count, so the client can trust total.
pub async fn page(
    pool: &PgPool,
    user_id: Uuid,
    after: i64,
    limit: i64,
) -> Result<Page, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let mut items: Vec<Item> = sqlx::query_as(
        "SELECT seq, item_id, version, ciphertext FROM items
         WHERE user_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
    )
    .bind(user_id)
    .bind(after)
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await?;
    let has_more = items.len() as i64 > limit;
    items.truncate(limit as usize);
    let total = if has_more {
        None
    } else {
        Some(
            sqlx::query_scalar("SELECT count(*) FROM items WHERE user_id = $1")
                .bind(user_id)
                .fetch_one(&mut *tx)
                .await?,
        )
    };
    tx.commit().await?;
    Ok(Page {
        items,
        has_more,
        total,
    })
}
