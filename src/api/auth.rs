use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderName, StatusCode};
use axum::response::{AppendHeaders, IntoResponse};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webauthn_rs::prelude::{
    CreationChallengeResponse, CredentialID, PublicKeyCredential, RegisterPublicKeyCredential,
    RequestChallengeResponse,
};

use super::{ApiError, FreshSession, Session, fresh_user};
use crate::app::App;
use crate::auth::{self, Asserted, Enroll, session_cookie};
use crate::db::credentials;

const MAX_WRAPPED_LEN: usize = 512;
const MAX_LABEL_LEN: usize = 64;

#[derive(Deserialize)]
pub struct RegisterStart {
    invite: Option<String>,
}

#[derive(Serialize)]
pub struct RegisterOptions {
    options: CreationChallengeResponse,
    ceremony: String,
}

// An invite creates a new user; otherwise a fresh session adds a passkey to its own user.
pub async fn register_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<RegisterStart>,
) -> Result<Json<RegisterOptions>, ApiError> {
    let (user, enroll) = match req.invite {
        Some(invite) => (
            auth::new_user(&app.keys.invite, &invite).ok_or(ApiError::Unauthorized)?,
            Enroll::NewUser,
        ),
        None => (fresh_user(&app, &headers).await?, Enroll::AddPasskey),
    };
    let exclude: Vec<CredentialID> = credentials::active_passkeys(&app.db, user)
        .await?
        .iter()
        .map(|p| p.cred_id().clone())
        .collect();
    let name = format!("eider-{}", &user.uuid().simple().to_string()[..8]);
    let (options, state) = app
        .webauthn
        .start_passkey_registration(user.uuid(), &name, "Eider", Some(exclude))
        .map_err(|e| ApiError::Internal(e.into()))?;
    let ceremony = auth::start_registration(&app.keys.ceremony, user, state, enroll);
    Ok(Json(RegisterOptions { options, ceremony }))
}

#[derive(Deserialize)]
pub struct RegisterFinish {
    ceremony: String,
    credential: RegisterPublicKeyCredential,
    label: String,
    #[serde(with = "crate::b64")]
    wrapped_dek: Vec<u8>,
}

#[derive(Serialize)]
pub struct Registered {
    user_id: Uuid,
}

pub async fn register_finish(
    State(app): State<Arc<App>>,
    Json(req): Json<RegisterFinish>,
) -> Result<impl IntoResponse, ApiError> {
    let (user, state, enroll) = auth::registration_state(&app.keys.ceremony, &req.ceremony)
        .ok_or(ApiError::BadRequest("ceremony"))?;
    let label = label(&req.label)?;
    if req.wrapped_dek.is_empty() || req.wrapped_dek.len() > MAX_WRAPPED_LEN {
        return Err(ApiError::BadRequest("wrapped_dek"));
    }
    let (asserted, passkey) =
        auth::verify_registration(&app.webauthn, user, &state, &req.credential)
            .ok_or(ApiError::BadRequest("passkey"))?;
    let added = credentials::insert(
        &app.db,
        credentials::NewCredential {
            user: asserted.user(),
            passkey: &passkey,
            wrapped_dek: &req.wrapped_dek,
            label,
            enroll,
        },
    )
    .await?;
    if !added {
        return Err(ApiError::Unauthorized);
    }
    let body = Registered {
        user_id: asserted.user().uuid(),
    };
    Ok((signed_in(&app, &asserted), Json(body)))
}

#[derive(Serialize)]
pub struct LoginOptions {
    options: RequestChallengeResponse,
    ceremony: String,
}

pub async fn login_start(State(app): State<Arc<App>>) -> Result<Json<LoginOptions>, ApiError> {
    let (options, state) = app
        .webauthn
        .start_discoverable_authentication()
        .map_err(|e| ApiError::Internal(e.into()))?;
    let ceremony = auth::start_login(&app.keys.ceremony, state);
    Ok(Json(LoginOptions { options, ceremony }))
}

#[derive(Deserialize)]
pub struct LoginFinish {
    ceremony: String,
    credential: PublicKeyCredential,
    // Set when re-checking a signed-in user: another account's passkey is refused, keeping the session.
    user_id: Option<Uuid>,
}

#[derive(Serialize)]
pub struct LoggedIn {
    user_id: Uuid,
    #[serde(with = "crate::b64")]
    wrapped_dek: Vec<u8>,
}

pub async fn login_finish(
    State(app): State<Arc<App>>,
    Json(req): Json<LoginFinish>,
) -> Result<impl IntoResponse, ApiError> {
    let state = auth::login_state(&app.keys.ceremony, &req.ceremony)
        .ok_or(ApiError::BadRequest("ceremony"))?;
    let (user, cred_id) = app
        .webauthn
        .identify_discoverable_authentication(&req.credential)
        .map_err(|_| ApiError::Unauthorized)?;
    if req.user_id.is_some_and(|expected| expected != user) {
        return Err(ApiError::BadRequest("wrong_account"));
    }
    let active = credentials::active(&app.db, user, cred_id)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let asserted = auth::verify_login(&app.webauthn, state, &req.credential, &active)
        .ok_or(ApiError::Unauthorized)?;
    let body = LoggedIn {
        user_id: asserted.user().uuid(),
        wrapped_dek: active.into_wrapped_dek(),
    };
    Ok((signed_in(&app, &asserted), Json(body)))
}

pub async fn logout(State(app): State<Arc<App>>) -> impl IntoResponse {
    (
        AppendHeaders([(SET_COOKIE, session_cookie(None, app.secure_cookie))]),
        StatusCode::NO_CONTENT,
    )
}

pub async fn credentials(
    State(app): State<Arc<App>>,
    Session(user): Session,
) -> Result<Json<Vec<credentials::Listed>>, ApiError> {
    Ok(Json(credentials::list(&app.db, user).await?))
}

pub async fn revoke(
    State(app): State<Arc<App>>,
    FreshSession(user): FreshSession,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match credentials::revoke(&app.db, user, &credential_id(&id)?).await? {
        credentials::Revoked::Done => Ok(StatusCode::NO_CONTENT),
        credentials::Revoked::NotFound => Err(ApiError::NotFound),
        credentials::Revoked::LastActive => Err(ApiError::BadRequest("last_passkey")),
    }
}

#[derive(Deserialize)]
pub struct Rename {
    label: String,
}

// A label changes nothing about access, so an ordinary session suffices.
pub async fn rename(
    State(app): State<Arc<App>>,
    Session(user): Session,
    Path(id): Path<String>,
    Json(req): Json<Rename>,
) -> Result<StatusCode, ApiError> {
    let label = label(&req.label)?;
    if credentials::rename(&app.db, user, &credential_id(&id)?, label).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::NotFound)
    }
}

fn credential_id(id: &str) -> Result<Vec<u8>, ApiError> {
    URL_SAFE_NO_PAD
        .decode(id)
        .map_err(|_| ApiError::BadRequest("credential"))
}

fn label(raw: &str) -> Result<&str, ApiError> {
    let label = raw.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL_LEN {
        return Err(ApiError::BadRequest("label"));
    }
    Ok(label)
}

// The only place a session cookie is set, and it needs a verified assertion.
fn signed_in(app: &App, asserted: &Asserted) -> AppendHeaders<[(HeaderName, String); 1]> {
    let token = auth::issue_session(&app.keys.session, asserted);
    AppendHeaders([(SET_COOKIE, session_cookie(Some(&token), app.secure_cookie))])
}
