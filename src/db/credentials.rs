use serde::Serialize;
use sqlx::types::Json;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;
use webauthn_rs::prelude::Passkey;

use crate::auth::{Enroll, UserId};

pub struct NewCredential<'a> {
    pub user: UserId,
    pub passkey: &'a Passkey,
    pub wrapped_dek: &'a [u8],
    pub label: &'a str,
    pub enroll: Enroll,
}

// Built only here, from row: its owner is row's owner.
pub struct Active {
    user_id: Uuid,
    passkey: Passkey,
    wrapped_dek: Vec<u8>,
}

impl Active {
    pub fn user_id(&self) -> Uuid {
        self.user_id
    }

    pub fn passkey(&self) -> &Passkey {
        &self.passkey
    }

    pub fn into_wrapped_dek(self) -> Vec<u8> {
        self.wrapped_dek
    }
}

#[derive(Serialize, FromRow)]
pub struct Listed {
    #[serde(with = "crate::b64")]
    pub id: Vec<u8>,
    pub label: String,
    pub created_ms: i64,
    pub revoked_ms: Option<i64>,
}

// Added passkey needs user, new user must be new: ceremony token alone does neither twice.
// Purge locks table: racing add waits, then finds no user.
pub async fn insert(pool: &PgPool, c: NewCredential<'_>) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO credentials (id, user_id, passkey, wrapped_dek, label)
         SELECT $1, $2, $3, $4, $5
         WHERE $6 = EXISTS (SELECT FROM credentials WHERE user_id = $2 AND revoked_at IS NULL)",
    )
    .bind(c.passkey.cred_id().as_slice())
    .bind(c.user.uuid())
    .bind(Json(c.passkey))
    .bind(c.wrapped_dek)
    .bind(c.label)
    .bind(c.enroll == Enroll::AddPasskey)
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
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
        user_id,
        passkey,
        wrapped_dek,
    }))
}

// True once per challenge: passkey takes only one issued after its last.
// Call after signature check: request without passkey must not write.
pub async fn answer(pool: &PgPool, passkey: &Passkey, issued: u64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE credentials SET last_challenge = $2
         WHERE id = $1 AND revoked_at IS NULL AND last_challenge < $2",
    )
    .bind(passkey.cred_id().as_slice())
    .bind(issued.cast_signed())
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

// Revoke always leaves one, so none = no such user.
pub async fn has_active(pool: &PgPool, user: UserId) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM credentials WHERE user_id = $1 AND revoked_at IS NULL)",
    )
    .bind(user.uuid())
    .fetch_one(pool)
    .await
}

pub async fn active_passkeys(pool: &PgPool, user: UserId) -> Result<Vec<Passkey>, sqlx::Error> {
    let rows: Vec<Json<Passkey>> = sqlx::query_scalar(
        "SELECT passkey FROM credentials WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user.uuid())
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|Json(p)| p).collect())
}

pub async fn list(pool: &PgPool, user: UserId) -> Result<Vec<Listed>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, label,
                (extract(epoch FROM created_at) * 1000)::bigint AS created_ms,
                (extract(epoch FROM revoked_at) * 1000)::bigint AS revoked_ms
         FROM credentials WHERE user_id = $1 ORDER BY created_at",
    )
    .bind(user.uuid())
    .fetch_all(pool)
    .await
}

// Row lock leaves active set of concurrent revoke as it is.
pub async fn rename(
    pool: &PgPool,
    user: UserId,
    id: &[u8],
    label: &str,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE credentials SET label = $3 WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user.uuid())
    .bind(id)
    .bind(label)
    .execute(pool)
    .await?;
    Ok(done.rows_affected() == 1)
}

pub enum Revoked {
    Done,
    NotFound,
    LastActive,
}

// Without lock two revokes each see other passkey active, and both succeed.
// NO KEY UPDATE = lock that UPDATE takes itself.
pub async fn revoke(pool: &PgPool, user: UserId, id: &[u8]) -> Result<Revoked, sqlx::Error> {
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
    .bind(user.uuid())
    .bind(id)
    .fetch_one(pool)
    .await?;
    Ok(match (found, done) {
        (_, true) => Revoked::Done,
        (true, false) => Revoked::LastActive,
        (false, false) => Revoked::NotFound,
    })
}

#[cfg(test)]
mod tests {
    use webauthn_rs::prelude::Passkey;

    // As webauthn-rs writes them (ES256: synced passkeys). Version that cannot read these locks everyone out.
    const STORED: [(&str, &str); 2] = [
        ("RS256", include_str!("fixtures/passkey-rs256.json")),
        ("ES256", include_str!("fixtures/passkey-es256.json")),
    ];

    #[test]
    fn stored_passkeys_still_parse() {
        for (alg, json) in STORED {
            let stored: serde_json::Value = serde_json::from_str(json).unwrap();
            let passkey: Passkey = serde_json::from_value(stored.clone())
                .unwrap_or_else(|e| panic!("{alg} passkey no longer parses: {e}"));
            assert_eq!(
                serde_json::to_value(&passkey).unwrap(),
                stored,
                "{alg} passkey is written as it was stored"
            );
        }
    }
}
