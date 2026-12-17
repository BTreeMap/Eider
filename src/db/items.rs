use serde::Serialize;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

// The newest row of an item is its current value. seq orders rows but stays server-side.
#[derive(Serialize)]
pub struct Item {
    #[serde(skip)]
    pub seq: i64,
    pub item_id: Uuid,
    #[serde(with = "crate::b64")]
    pub ciphertext: Vec<u8>,
}

// total is None while more pages remain.
pub struct Page {
    pub items: Vec<Item>,
    pub total: Option<i64>,
}

pub async fn append(
    pool: &PgPool,
    user_id: Uuid,
    item_id: Uuid,
    ciphertext: &[u8],
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO items (user_id, item_id, ciphertext) VALUES ($1, $2, $3)")
        .bind(user_id)
        .bind(item_id)
        .bind(ciphertext)
        .execute(pool)
        .await?;
    Ok(())
}

#[derive(FromRow)]
struct PageRow {
    seq: Option<i64>,
    item_id: Option<Uuid>,
    ciphertext: Option<Vec<u8>>,
    total: Option<i64>,
}

// One statement is one snapshot, so total matches the page. The count runs only on the last page;
// the left join keeps total when the page is empty.
pub async fn page(
    pool: &PgPool,
    user_id: Uuid,
    after: i64,
    limit: i64,
) -> Result<Page, sqlx::Error> {
    let rows: Vec<PageRow> = sqlx::query_as(
        "SELECT p.seq, p.item_id, p.ciphertext, t.total
         FROM (SELECT CASE WHEN EXISTS (SELECT FROM items WHERE user_id = $1 AND seq > $2 OFFSET $3)
                      THEN NULL
                      ELSE (SELECT count(*) FROM items WHERE user_id = $1) END AS total) t
         LEFT JOIN (SELECT seq, item_id, ciphertext FROM items
                    WHERE user_id = $1 AND seq > $2 ORDER BY seq LIMIT $3) p ON true",
    )
    .bind(user_id)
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
                item_id: r.item_id?,
                ciphertext: r.ciphertext?,
            })
        })
        .collect();
    items.sort_unstable_by_key(|i| i.seq);
    Ok(Page { items, total })
}
