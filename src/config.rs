use std::net::SocketAddr;

use anyhow::{Context, Result, bail};
use webauthn_rs::prelude::Url;

const MIN_SECRET_LEN: usize = 32;

pub struct Config {
    pub database_url: String,
    pub database_max_connections: u32,
    pub listen_addr: SocketAddr,
    pub rp_id: String,
    pub origin: Url,
    pub secret: Vec<u8>,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Ok(Self {
            database_url: require("DATABASE_URL")?,
            database_max_connections: parse_or("DATABASE_MAX_CONNECTIONS", 8)?,
            listen_addr: parse_or("EIDER_LISTEN_ADDR", "0.0.0.0:8080".parse()?)?,
            rp_id: require("EIDER_RP_ID")?,
            origin: require("EIDER_ORIGIN")?
                .parse()
                .context("EIDER_ORIGIN must be a URL")?,
            secret: secret_from_env()?,
        })
    }
}

pub fn secret_from_env() -> Result<Vec<u8>> {
    let secret = require("EIDER_SERVER_SECRET")?.into_bytes();
    if secret.len() < MIN_SECRET_LEN {
        bail!("EIDER_SERVER_SECRET must be at least {MIN_SECRET_LEN} bytes");
    }
    Ok(secret)
}

fn require(name: &str) -> Result<String> {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .with_context(|| format!("{name} is required"))
}

fn parse_or<T: std::str::FromStr>(name: &str, default: T) -> Result<T>
where
    T::Err: std::error::Error + Send + Sync + 'static,
{
    match std::env::var(name) {
        Ok(v) if !v.is_empty() => v.parse().with_context(|| format!("invalid {name}")),
        _ => Ok(default),
    }
}
