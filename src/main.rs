use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use tokio::net::TcpListener;

use eider::app::{App, relay_limiter};
use eider::auth::{Invite, webauthn};
use eider::config::{Config, secret_from_env};
use eider::ddg::Ddg;
use eider::keys::Keys;
use eider::{api, db};

const DDG_BASE: &str = "https://quack.duckduckgo.com/api/";

#[derive(Parser)]
#[command(name = "eider", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server (default).
    Serve,
    /// Print an invite token that allows one or more registrations.
    Invite {
        /// Hours until the invite expires, at most a year.
        #[arg(long, default_value_t = 24, value_parser = clap::value_parser!(u64).range(1..=8760))]
        hours: u64,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();
    match Cli::parse().command.unwrap_or(Command::Serve) {
        Command::Serve => serve(Config::from_env()?).await,
        Command::Invite { hours } => {
            let keys = Keys::derive(&secret_from_env()?);
            println!(
                "{}",
                keys.invite
                    .issue(&Invite, Duration::from_secs(hours * 3600))
            );
            Ok(())
        }
    }
}

async fn serve(config: Config) -> Result<()> {
    let db = db::connect(&config.database_url, config.database_max_connections)
        .await
        .context("connect to PostgreSQL")?;
    let app = Arc::new(App {
        db,
        keys: Keys::derive(&config.secret),
        webauthn: webauthn(&config.rp_id, &config.origin)?,
        ddg: Ddg::new(DDG_BASE.parse()?),
        relay_limit: relay_limiter(),
        origin: config.origin.origin().ascii_serialization(),
        secure_cookie: config.origin.scheme() == "https",
    });
    let listener = TcpListener::bind(config.listen_addr)
        .await
        .with_context(|| format!("bind {}", config.listen_addr))?;
    tracing::info!(addr = %config.listen_addr, rp_id = %config.rp_id, origin = %app.origin, "listening");
    axum::serve(listener, api::router(app))
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}
