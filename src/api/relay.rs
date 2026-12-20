use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::response::IntoResponse;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use super::{ApiError, Session};
use crate::app::App;
use crate::seal::{ReplyKey, SealError};
use crate::token::now_ms;

const FRESHNESS_MS: u64 = 5 * 60 * 1000;

pub async fn seal_key(State(app): State<Arc<App>>) -> impl IntoResponse {
    #[derive(Serialize)]
    struct Key {
        kid: String,
        public_key: String,
    }
    let key = &app.keys.seal;
    Json(Key {
        kid: key.kid.clone(),
        public_key: URL_SAFE_NO_PAD.encode(&key.public),
    })
}

#[derive(Deserialize)]
struct Fresh<T> {
    ts: u64,
    #[serde(flatten)]
    secret: T,
}

fn open<T: DeserializeOwned>(
    app: &App,
    envelope: &str,
    path: &str,
) -> Result<(T, ReplyKey), ApiError> {
    let opened = app.keys.seal.open(envelope, path).map_err(|e| match e {
        SealError::UnknownKid => ApiError::BadRequest("unknown_kid"),
        SealError::Malformed => ApiError::BadRequest("sealed"),
    })?;
    let fresh: Fresh<T> =
        serde_json::from_slice(&opened.plaintext).map_err(|_| ApiError::BadRequest("sealed"))?;
    if !within_window(fresh.ts, now_ms()) {
        return Err(ApiError::BadRequest("stale"));
    }
    Ok((fresh.secret, opened.reply))
}

fn admit(app: &App) -> Result<(), ApiError> {
    app.relay_limit.check().map_err(|_| ApiError::RateLimited)
}

// Sealed fields are accepted within FRESHNESS_MS of server time, either side, for client clock skew.
fn within_window(ts: u64, now: u64) -> bool {
    now.abs_diff(ts) <= FRESHNESS_MS
}

// A Duck username or alias local part: 1 to 64 bytes of ASCII letters and digits, plus '-' for
// aliases. Nothing that could change a DuckDuckGo URL survives.
// DuckDuckGo names: letters and digits plus one extra byte. A username may hold `_` (the rule in
// DuckDuckGo's browser extension); a generated alias holds `-`.
const USERNAME_EXTRA: u8 = b'_';
const ALIAS_EXTRA: u8 = b'-';

fn duck_local(s: &str, extra: u8) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == extra)
}

fn username(raw: &str) -> Result<&str, ApiError> {
    duck_local(raw, USERNAME_EXTRA)
        .then_some(raw)
        .ok_or(ApiError::BadRequest("username"))
}

#[derive(Deserialize)]
pub struct LoginLink {
    username: String,
}

pub async fn login_link(
    State(app): State<Arc<App>>,
    _: Session,
    Json(req): Json<LoginLink>,
) -> Result<axum::http::StatusCode, ApiError> {
    admit(&app)?;
    app.ddg.login_link(username(&req.username)?).await?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Login {
    username: String,
    sealed: String,
}

#[derive(Deserialize)]
struct Otp {
    otp: String,
}

#[derive(Serialize)]
pub struct Sealed {
    sealed: String,
}

pub async fn login(
    State(app): State<Arc<App>>,
    _: Session,
    Json(req): Json<Login>,
) -> Result<Json<Sealed>, ApiError> {
    admit(&app)?;
    let (Otp { otp }, reply) = open(&app, &req.sealed, "/api/v1/ddg/login")?;
    let account = app.ddg.login(username(&req.username)?, &otp).await?;
    let plaintext = serde_json::to_vec(&account).map_err(|e| ApiError::Internal(e.into()))?;
    Ok(Json(Sealed {
        sealed: reply.seal(&plaintext),
    }))
}

#[derive(Deserialize)]
struct Token {
    token: String,
}

#[derive(Deserialize)]
pub struct Generate {
    sealed: String,
}

#[derive(Serialize)]
pub struct Generated {
    address: String,
}

pub async fn generate(
    State(app): State<Arc<App>>,
    _: Session,
    Json(req): Json<Generate>,
) -> Result<Json<Generated>, ApiError> {
    admit(&app)?;
    let (Token { token }, _) = open(&app, &req.sealed, "/api/v1/ddg/generate")?;
    let address = app.ddg.generate(&token).await?;
    Ok(Json(Generated { address }))
}

#[derive(Deserialize)]
pub struct StatusReq {
    address: String,
    sealed: String,
}

// Sealed with the token, so a proxy in the path cannot flip the requested state.
#[derive(Deserialize)]
struct SetActive {
    token: String,
    active: bool,
}

#[derive(Serialize)]
pub struct StatusBody {
    active: Option<bool>,
}

pub async fn status(
    State(app): State<Arc<App>>,
    _: Session,
    Json(req): Json<StatusReq>,
) -> Result<Json<StatusBody>, ApiError> {
    admit(&app)?;
    let (SetActive { token, active }, _) = open(&app, &req.sealed, "/api/v1/ddg/status")?;
    let local = req
        .address
        .strip_suffix("@duck.com")
        .unwrap_or(&req.address);
    if !duck_local(local, ALIAS_EXTRA) {
        return Err(ApiError::BadRequest("address"));
    }
    let active = app.ddg.set_active(&token, local, active).await?;
    Ok(Json(StatusBody { active }))
}

#[cfg(kani)]
mod proofs {
    use super::*;

    // The window is exactly |now - ts| <= FRESHNESS_MS for all u64 timestamps.
    #[kani::proof]
    fn window_is_symmetric_and_exact() {
        let (ts, now): (u64, u64) = (kani::any(), kani::any());
        let spec = (now as i128 - ts as i128).abs() <= FRESHNESS_MS as i128;
        assert_eq!(within_window(ts, now), spec);
    }

    // Accepted names hold only URL-unreserved bytes, so they cannot alter a query string or path.
    #[kani::proof]
    #[kani::unwind(10)]
    fn accepted_names_are_url_safe() {
        let bytes: [u8; 8] = kani::any();
        let len: usize = kani::any();
        kani::assume(len <= 8);
        let extra = if kani::any() {
            USERNAME_EXTRA
        } else {
            ALIAS_EXTRA
        };
        if let Ok(s) = std::str::from_utf8(&bytes[..len])
            && duck_local(s, extra)
        {
            kani::cover!(
                s.bytes().any(|b| b == extra),
                "an accepted name with its extra byte"
            );
            assert!(!s.is_empty());
            for b in s.bytes() {
                assert!(b.is_ascii_alphanumeric() || b == extra);
                assert!(!matches!(
                    b,
                    b'&' | b'=' | b'?' | b'#' | b'/' | b'%' | b'+' | b' ' | b'@'
                ));
            }
        }
    }
}
