use std::time::Duration;

use anyhow::Result;
use axum::http::HeaderMap;
use axum::http::header::COOKIE;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webauthn_rs::prelude::{
    DiscoverableAuthentication, PasskeyAuthentication, PasskeyRegistration, Url,
};
use webauthn_rs::{Webauthn, WebauthnBuilder};

use crate::token::{MacKey, now_ms};

pub const LOGIN_TTL: Duration = Duration::from_secs(30);
pub const REGISTER_TTL: Duration = Duration::from_secs(120);
pub const FRESH_TTL: Duration = Duration::from_secs(120);
pub const SESSION_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
const SESSION_COOKIE: &str = "eider_session";

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Ceremony {
    Login {
        state: DiscoverableAuthentication,
    },
    Register {
        user: Uuid,
        state: PasskeyRegistration,
    },
    Confirm {
        user: Uuid,
        state: PasskeyAuthentication,
    },
}

// Issued only right after a passkey assertion, so iat is when the user last proved a passkey.
#[derive(Serialize, Deserialize)]
pub struct SessionClaims {
    pub user: Uuid,
    pub iat: u64,
}

impl SessionClaims {
    pub fn new(user: Uuid) -> Self {
        Self {
            user,
            iat: now_ms(),
        }
    }

    // Fresh sessions may add or revoke passkeys.
    pub fn is_fresh(&self) -> bool {
        now_ms().saturating_sub(self.iat) <= FRESH_TTL.as_millis() as u64
    }
}

#[derive(Serialize, Deserialize)]
pub struct Invite;

pub fn webauthn(rp_id: &str, origin: &Url) -> Result<Webauthn> {
    Ok(WebauthnBuilder::new(rp_id, origin)?
        .rp_name("Eider")
        .timeout(LOGIN_TTL)
        .build()?)
}

pub fn session(headers: &HeaderMap, key: &MacKey) -> Option<SessionClaims> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().strip_prefix(SESSION_COOKIE)?.strip_prefix('='))
        .find_map(|token| key.accept(token))
}

pub fn session_cookie(token: Option<&str>, secure: bool) -> String {
    let (value, max_age) = match token {
        Some(t) => (t, SESSION_TTL.as_secs()),
        None => ("", 0),
    };
    let secure = if secure { "; Secure" } else { "" };
    format!(
        "{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn reads_session_among_cookies() {
        let key = MacKey::derive("t", b"0123456789abcdef0123456789abcdef");
        let user = Uuid::new_v4();
        let token = key.issue(&SessionClaims::new(user), SESSION_TTL);
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("a=b; {SESSION_COOKIE}={token}; c=d")).unwrap(),
        );
        let found = session(&headers, &key).unwrap();
        assert_eq!(found.user, user);
        assert!(found.is_fresh());
    }

    #[test]
    fn freshness_expires() {
        let mut s = SessionClaims::new(Uuid::new_v4());
        assert!(s.is_fresh());
        s.iat -= FRESH_TTL.as_millis() as u64 + 1;
        assert!(!s.is_fresh());
    }

    #[test]
    fn ignores_forged_session() {
        let key = MacKey::derive("t", b"0123456789abcdef0123456789abcdef");
        let other = MacKey::derive("u", b"0123456789abcdef0123456789abcdef");
        let mut headers = HeaderMap::new();
        let token = other.issue(&SessionClaims::new(Uuid::new_v4()), SESSION_TTL);
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE}={token}")).unwrap(),
        );
        assert!(session(&headers, &key).is_none());
    }
}
