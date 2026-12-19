pub mod credentials;
pub mod items;
pub mod users;

use std::time::Duration;

use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

pub async fn connect(url: &str, max_connections: u32) -> Result<PgPool, sqlx::Error> {
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(10))
        .connect(url)
        .await?;
    // Applied migrations are recorded with checksums; an edited one fails here.
    sqlx::migrate!().run(&pool).await?;
    Ok(pool)
}
