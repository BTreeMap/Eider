use serde::Serialize;
use sqlx::types::Json;
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;
use webauthn_rs::prelude::Passkey;

pub struct NewCredential<'a> {
    pub user_id: Uuid,
    pub passkey: &'a Passkey,
    pub wrapped_dek: &'a [u8],
    pub label: &'a str,
}

pub struct Active {
    pub passkey: Passkey,
    pub wrapped_dek: Vec<u8>,
}

#[derive(Serialize, FromRow)]
pub struct Listed {
    #[serde(with = "crate::b64")]
    pub id: Vec<u8>,
    pub label: String,
    pub created_ms: i64,
    pub revoked_ms: Option<i64>,
}

pub async fn insert(conn: &mut PgConnection, c: NewCredential<'_>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO credentials (id, user_id, passkey, wrapped_dek, label) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(c.passkey.cred_id().as_slice())
    .bind(c.user_id)
    .bind(Json(c.passkey))
    .bind(c.wrapped_dek)
    .bind(c.label)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn active(
    pool: &PgPool,
    user_id: Uuid,
    id: &[u8],
) -> Result<Option<Active>, sqlx::Error> {
    let row: Option<(Json<Passkey>, Vec<u8>)> = sqlx::query_as(
        "SELECT passkey, wrapped_dek FROM credentials WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(|(Json(passkey), wrapped_dek)| Active {
        passkey,
        wrapped_dek,
    }))
}

pub async fn active_passkeys(pool: &PgPool, user_id: Uuid) -> Result<Vec<Passkey>, sqlx::Error> {
    let rows: Vec<Json<Passkey>> = sqlx::query_scalar(
        "SELECT passkey FROM credentials WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|Json(p)| p).collect())
}

pub async fn active_ids(pool: &PgPool, user_id: Uuid) -> Result<Vec<Vec<u8>>, sqlx::Error> {
    sqlx::query_scalar("SELECT id FROM credentials WHERE user_id = $1 AND revoked_at IS NULL")
        .bind(user_id)
        .fetch_all(pool)
        .await
}

pub async fn list(pool: &PgPool, user_id: Uuid) -> Result<Vec<Listed>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, label,
                (extract(epoch FROM created_at) * 1000)::bigint AS created_ms,
                (extract(epoch FROM revoked_at) * 1000)::bigint AS revoked_ms
         FROM credentials WHERE user_id = $1 ORDER BY created_at",
    )
    .bind(user_id)
    .fetch_all(pool)
    .await
}

pub enum Revoked {
    Done,
    NotFound,
    LastActive,
}

// Locking the user's active rows serialises concurrent revokes; without it two can each see the other
// still active and both succeed. NO KEY UPDATE is the lock the UPDATE itself takes.
pub async fn revoke(pool: &PgPool, user_id: Uuid, id: &[u8]) -> Result<Revoked, sqlx::Error> {
    let (found, done): (bool, bool) = sqlx::query_as(
        "WITH active AS (
             SELECT id FROM credentials WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id FOR NO KEY UPDATE
         ), revoked AS (
             UPDATE credentials SET revoked_at = now()
             WHERE id = $2 AND id IN (SELECT id FROM active) AND (SELECT count(*) FROM active) > 1
             RETURNING id
         )
         SELECT EXISTS (SELECT 1 FROM active WHERE id = $2), EXISTS (SELECT 1 FROM revoked)",
    )
    .bind(user_id)
    .bind(id)
    .fetch_one(pool)
    .await?;
    Ok(match (found, done) {
        (_, true) => Revoked::Done,
        (true, false) => Revoked::LastActive,
        (false, false) => Revoked::NotFound,
    })
}
