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

use crate::token::MacKey;

pub const LOGIN_TTL: Duration = Duration::from_secs(30);
pub const REGISTER_TTL: Duration = Duration::from_secs(120);
pub const STEP_UP_TTL: Duration = Duration::from_secs(120);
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
        fresh: bool,
        state: PasskeyRegistration,
    },
    Confirm {
        user: Uuid,
        state: PasskeyAuthentication,
    },
}

// Proof of a passkey assertion moments ago; a session cookie alone cannot add or revoke passkeys.
#[derive(Serialize, Deserialize)]
pub struct StepUp(pub Uuid);

#[derive(Serialize, Deserialize)]
pub struct Invite;

pub fn webauthn(rp_id: &str, origin: &Url) -> Result<Webauthn> {
    Ok(WebauthnBuilder::new(rp_id, origin)?
        .rp_name("Eider")
        .timeout(LOGIN_TTL)
        .build()?)
}

pub fn session_user(headers: &HeaderMap, key: &MacKey) -> Option<Uuid> {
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
        let token = key.issue(&user, SESSION_TTL);
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("a=b; {SESSION_COOKIE}={token}; c=d")).unwrap(),
        );
        assert_eq!(session_user(&headers, &key), Some(user));
    }

    #[test]
    fn ignores_forged_session() {
        let key = MacKey::derive("t", b"0123456789abcdef0123456789abcdef");
        let other = MacKey::derive("u", b"0123456789abcdef0123456789abcdef");
        let mut headers = HeaderMap::new();
        let token = other.issue(&Uuid::new_v4(), SESSION_TTL);
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE}={token}")).unwrap(),
        );
        assert_eq!(session_user(&headers, &key), None);
    }
}
