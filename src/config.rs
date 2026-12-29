use std::net::SocketAddr;
use std::num::NonZeroU32;

use anyhow::{Context, Result, bail};
use webauthn_rs::prelude::Url;

use crate::settings::{self, Settings};

const MIN_SECRET_LEN: usize = 32;

#[cfg_attr(test, derive(Debug))]
pub struct Config {
    pub database_url: String,
    pub database_max_connections: u32,
    pub listen_addr: SocketAddr,
    pub rp_id: String,
    pub origin: Url,
    pub secret: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        Self::read(&settings::from_env())
    }

    fn read<F: Fn(&str) -> Option<String>>(settings: &Settings<F>) -> Result<Self> {
        Ok(Self {
            database_url: settings.required("DATABASE_URL")?,
            database_max_connections: settings
                .parsed("DATABASE_MAX_CONNECTIONS")?
                .map_or(8, NonZeroU32::get),
            listen_addr: settings.address("EIDER_LISTEN_ADDR", 8080)?,
            // Hosts have no case, but WebAuthn compares bytes.
            rp_id: settings.required("EIDER_RP_ID")?.to_ascii_lowercase(),
            origin: settings
                .required("EIDER_ORIGIN")?
                .parse()
                .context("EIDER_ORIGIN is no URL, such as https://eider.example.com")?,
            secret: secret(settings)?,
        })
    }
}

// Command that makes an invite needs nothing else.
pub fn secret<F: Fn(&str) -> Option<String>>(settings: &Settings<F>) -> Result<String> {
    let secret = settings
        .secret("EIDER_SERVER_SECRET")
        .context("EIDER_SERVER_SECRET must be set")?;
    if secret.len() < MIN_SECRET_LEN {
        let length = secret.len();
        bail!("EIDER_SERVER_SECRET has {length} characters and needs {MIN_SECRET_LEN} or more");
    }
    Ok(secret)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::tests::are_as_documented;

    #[test]
    fn settings_are_as_documented() {
        let all = [
            ("DATABASE_URL", "x"),
            (
                "EIDER_SERVER_SECRET",
                "a secret for tests only, 32 characters or more",
            ),
            ("EIDER_RP_ID", "x"),
            ("EIDER_ORIGIN", "https://x"),
        ];
        are_as_documented(&[&all], |settings| {
            Ok(format!("{:?}", Config::read(&settings)?))
        });
    }

    #[test]
    fn a_short_secret_stops_the_start() {
        let settings = Settings(|_: &str| Some("x".repeat(MIN_SECRET_LEN - 1)));
        assert_eq!(
            secret(&settings).unwrap_err().to_string(),
            "EIDER_SERVER_SECRET has 31 characters and needs 32 or more"
        );
    }

    #[test]
    fn an_rp_id_fits_its_origin_in_any_case() {
        let fits = |rp_id: &str| {
            let settings = Settings(|name: &str| {
                Some(match name {
                    "EIDER_RP_ID" => rp_id.to_owned(),
                    "EIDER_ORIGIN" => "https://Eider.Example.com:443/".to_owned(),
                    "EIDER_SERVER_SECRET" => "x".repeat(MIN_SECRET_LEN),
                    "DATABASE_URL" => "x".to_owned(),
                    _ => return None,
                })
            });
            let config = Config::read(&settings).unwrap();
            crate::auth::webauthn(&config.rp_id, &config.origin).is_ok()
        };
        for rp_id in ["eider.example.com", " Eider.Example.COM", "Example.com"] {
            assert!(fits(rp_id), "{rp_id}");
        }
        assert!(!fits("other.example.com"));
    }
}
