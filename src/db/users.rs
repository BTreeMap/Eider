use sqlx::{FromRow, PgPool};
use uuid::Uuid;

// For the admin commands. A user exists while it has a passkey; names are the active passkeys' names.
#[derive(FromRow)]
pub struct Summary {
    pub id: Uuid,
    pub created: String,
    pub names: Vec<String>,
    pub items: i64,
    pub size: String,
}

pub async fn list(pool: &PgPool) -> Result<Vec<Summary>, sqlx::Error> {
    sqlx::query_as(
        "SELECT c.user_id AS id,
                to_char(min(c.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created,
                coalesce(array_agg(c.label ORDER BY c.created_at) FILTER (WHERE c.revoked_at IS NULL), '{}') AS names,
                coalesce(i.items, 0) AS items,
                pg_size_pretty(coalesce(i.bytes, 0)) AS size
         FROM credentials c
         LEFT JOIN (SELECT user_id, count(*) AS items, sum(octet_length(ciphertext))::bigint AS bytes
                    FROM items GROUP BY user_id) i ON i.user_id = c.user_id
         GROUP BY c.user_id, i.items, i.bytes
         ORDER BY min(c.created_at), c.user_id",
    )
    .fetch_all(pool)
    .await
}

pub struct Purged {
    pub passkeys: u64,
    pub items: u64,
}

// SHARE blocks writes (not reads) to both tables until commit. A blocked append or added passkey takes its
// snapshot after the lock, sees the passkeys gone and inserts nothing (items::append, credentials::insert):
// no row outlives the user, and no registration under way brings it back.
pub async fn purge(pool: &PgPool, user: Uuid) -> Result<Purged, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("LOCK TABLE items, credentials IN SHARE MODE")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT set_config('eider.purge', $1, true)")
        .bind(user.to_string())
        .execute(&mut *tx)
        .await?;
    let passkeys = sqlx::query("DELETE FROM credentials WHERE user_id = $1")
        .bind(user)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    let items = sqlx::query("DELETE FROM items WHERE user_id = $1")
        .bind(user)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    Ok(Purged { passkeys, items })
}
