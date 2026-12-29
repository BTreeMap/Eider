pub mod credentials;
pub mod items;
pub mod users;

use std::time::Duration;

use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection, PgPool};

// PostgreSQL that restarts leaves dead connections behind. One that worked a moment ago is not asked again: that would
// be a second round trip for every query.
const TRUSTED: Duration = Duration::from_secs(1);

pub async fn connect(url: &str, max_connections: u32) -> Result<PgPool, sqlx::Error> {
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(10))
        .test_before_acquire(false)
        .before_acquire(|connection, use_| {
            Box::pin(async move { Ok(use_.idle_for < TRUSTED || connection.ping().await.is_ok()) })
        })
        .connect(url)
        .await?;
    // Edited migration fails here: checksums differ.
    sqlx::migrate!().run(&pool).await?;
    Ok(pool)
}
