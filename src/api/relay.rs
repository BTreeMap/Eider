use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::header::CACHE_CONTROL;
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
    (
        [(CACHE_CONTROL, "public, max-age=31536000, immutable")],
        Json(Key {
            kid: key.kid.clone(),
            public_key: URL_SAFE_NO_PAD.encode(&key.public),
        }),
    )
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
    if now_ms().abs_diff(fresh.ts) > FRESHNESS_MS {
        return Err(ApiError::BadRequest("stale"));
    }
    Ok((fresh.secret, opened.reply))
}

fn admit(app: &App) -> Result<(), ApiError> {
    app.relay_limit.check().map_err(|_| ApiError::RateLimited)
}

fn username(raw: &str) -> Result<&str, ApiError> {
    let ok = !raw.is_empty() && raw.len() <= 64 && raw.bytes().all(|b| b.is_ascii_alphanumeric());
    ok.then_some(raw).ok_or(ApiError::BadRequest("username"))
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
    let (Token { token }, _) = open(&app, &req.sealed, "/api/v1/ddg/status")?;
    let local = req
        .address
        .strip_suffix("@duck.com")
        .unwrap_or(&req.address);
    let ok = !local.is_empty()
        && local.len() <= 64
        && local
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !ok {
        return Err(ApiError::BadRequest("address"));
    }
    let active = app.ddg.status(&token, local).await?;
    Ok(Json(StatusBody { active }))
}
