use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

pub struct Recovery {
    pub verifier: Vec<u8>,
    pub wrapped_dek: Vec<u8>,
}

pub async fn create(
    conn: &mut PgConnection,
    id: Uuid,
    recovery: &Recovery,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO users (id, recovery_verifier, recovery_wrapped_dek) VALUES ($1, $2, $3)",
    )
    .bind(id)
    .bind(&recovery.verifier)
    .bind(&recovery.wrapped_dek)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn recovery(pool: &PgPool, id: Uuid) -> Result<Option<Recovery>, sqlx::Error> {
    let row: Option<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT recovery_verifier, recovery_wrapped_dek FROM users WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(verifier, wrapped_dek)| Recovery {
        verifier,
        wrapped_dek,
    }))
}
