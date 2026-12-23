use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};

use anyhow::{Context, Result, bail};
use tokio::net::TcpSocket;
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
            listen_addr: or_ipv4(parse_or(
                "EIDER_LISTEN_ADDR",
                (Ipv6Addr::UNSPECIFIED, 8080).into(),
            )?),
            rp_id: as_browsers_write(&require("EIDER_RP_ID")?),
            origin: require("EIDER_ORIGIN")?
                .parse()
                .context("EIDER_ORIGIN must be a URL")?,
            secret: secret_from_env()?,
        })
    }
}

// Hosts have no case, but WebAuthn compares bytes.
fn as_browsers_write(host: &str) -> String {
    host.trim().to_ascii_lowercase()
}

// `[::]` takes IPv4 too, but fails on kernel without IPv6.
fn or_ipv4(addr: SocketAddr) -> SocketAddr {
    if addr.ip() == Ipv6Addr::UNSPECIFIED && TcpSocket::new_v6().is_err() {
        return (Ipv4Addr::UNSPECIFIED, addr.port()).into();
    }
    addr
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

#[cfg(test)]
mod tests {
    use std::net::{TcpListener, TcpStream};

    use super::{as_browsers_write, or_ipv4};

    #[test]
    fn every_interface_takes_ipv4_with_or_without_ipv6() {
        let listener = TcpListener::bind(or_ipv4("[::]:0".parse().unwrap())).unwrap();
        let port = listener.local_addr().unwrap().port();
        TcpStream::connect(("127.0.0.1", port)).unwrap();
    }

    #[test]
    fn an_rp_id_fits_its_origin_in_any_case() {
        let origin = "https://Eider.Example.com:443/".parse().unwrap();
        for rp_id in ["eider.example.com", " Eider.Example.COM", "Example.com"] {
            assert!(crate::auth::webauthn(&as_browsers_write(rp_id), &origin).is_ok());
        }
        assert!(crate::auth::webauthn("other.example.com", &origin).is_err());
    }

    #[test]
    fn a_chosen_address_is_kept() {
        for text in ["127.0.0.1:8080", "0.0.0.0:8080", "[::1]:8080"] {
            let addr = text.parse().unwrap();
            assert_eq!(or_ipv4(addr), addr);
        }
    }
}
