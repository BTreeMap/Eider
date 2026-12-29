use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use tokio::net::TcpListener;
use tokio::sync::watch;

use eider::app::{App, RelayLimit};
use eider::auth::{Invite, webauthn};
use eider::config::{self, Config};
use eider::ddg::Ddg;
use eider::keys::Keys;
use eider::{api, db, settings};

// musl malloc: one lock for all threads.
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

const DDG_BASE: &str = "https://quack.duckduckgo.com/api/";

/// Version of this commit, `0.1.0-20261226-1a2b3c4`, set by CI. Without it, number alone.
const VERSION: &str = match option_env!("BUILD_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Parser)]
#[command(name = "eider", version = VERSION, about)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server (default).
    Serve,
    /// Print an invite. It works more than once until it expires.
    Invite {
        /// Hours until the invite expires, at most a year.
        #[arg(long, default_value_t = 24, value_parser = clap::value_parser!(u64).range(1..=8760))]
        hours: u64,
    },
    /// List or delete users. Needs only DATABASE_URL.
    Users {
        #[command(subcommand)]
        command: Users,
    },
}

#[derive(Subcommand)]
enum Users {
    /// Show each user's id, passkey names, item count and storage.
    List,
    /// Delete a user and everything stored for them. Their sessions end at once.
    Delete { id: uuid::Uuid },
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
            let keys = Keys::derive(config::secret(&settings::from_env())?.as_bytes());
            println!(
                "{}",
                keys.invite
                    .issue(&Invite, Duration::from_secs(hours * 3600))
            );
            Ok(())
        }
        Command::Users { command } => users(command).await,
    }
}

async fn users(command: Users) -> Result<()> {
    let url = settings::from_env().required("DATABASE_URL")?;
    let db = db::connect(&url, 1)
        .await
        .context("connect to PostgreSQL")?;
    match command {
        Users::List => {
            let rows = db::users::list(&db).await?;
            println!(
                "{:<36}  {:<10}  {:>6}  {:>10}  PASSKEYS",
                "USER", "CREATED", "ITEMS", "SIZE"
            );
            for u in rows {
                // Users choose names: control characters must not reach terminal.
                let names: Vec<String> = u
                    .names
                    .iter()
                    .map(|n| {
                        n.chars()
                            .map(|c| if c.is_control() { '\u{fffd}' } else { c })
                            .collect()
                    })
                    .collect();
                println!(
                    "{:<36}  {:<10}  {:>6}  {:>10}  {}",
                    u.id,
                    u.created,
                    u.items,
                    u.size,
                    names.join(", ")
                );
            }
        }
        Users::Delete { id } => {
            let done = db::users::purge(&db, id).await?;
            if done.passkeys == 0 && done.items == 0 {
                anyhow::bail!("No user {id}.");
            }
            println!(
                "Deleted user {id}: {} passkeys, {} items.",
                done.passkeys, done.items
            );
        }
    }
    Ok(())
}

async fn serve(config: Config) -> Result<()> {
    let db = db::connect(&config.database_url, config.database_max_connections)
        .await
        .context("connect to PostgreSQL")?;
    let app = Arc::new(App {
        db,
        keys: Keys::derive(config.secret.as_bytes()),
        webauthn: webauthn(&config.rp_id, &config.origin)?,
        ddg: Ddg::new(DDG_BASE.parse()?),
        relay_limit: RelayLimit::default(),
        origin: config.origin.origin().ascii_serialization(),
        secure_cookie: config.origin.scheme() == "https",
    });
    let listener = TcpListener::bind(config.listen_addr)
        .await
        .with_context(|| format!("bind {}", config.listen_addr))?;
    let addr = listener.local_addr()?;
    tracing::info!(version = VERSION, %addr, rp_id = %config.rp_id, origin = %app.origin, "listening");
    let (stop, stopped) = watch::channel(false);
    tokio::spawn(async move {
        shutdown().await;
        let _ = stop.send(true);
    });
    let stopping = |mut stop: watch::Receiver<bool>| async move {
        let _ = stop.wait_for(|stop| *stop).await;
    };
    let server =
        axum::serve(listener, api::router(app)).with_graceful_shutdown(stopping(stopped.clone()));
    // Request that never ends must not hold up a restart.
    tokio::select! {
        served = server => served?,
        () = async { stopping(stopped).await; tokio::time::sleep(GRACE).await } => {}
    }
    Ok(())
}

// Docker kills after 10 seconds.
const GRACE: Duration = Duration::from_secs(3);

async fn shutdown() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("install SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
}
