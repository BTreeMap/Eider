use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::http::header::SET_COOKIE;
use axum::response::{AppendHeaders, IntoResponse};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webauthn_rs::prelude::{
    CreationChallengeResponse, CredentialID, PublicKeyCredential, RegisterPublicKeyCredential,
    RequestChallengeResponse,
};

use super::{ApiError, Session};
use crate::app::App;
use crate::auth::{
    Ceremony, Invite, LOGIN_TTL, REGISTER_TTL, SESSION_TTL, STEP_UP_TTL, StepUp, session_cookie,
};
use crate::db::credentials;

const MAX_WRAPPED_LEN: usize = 512;
const MAX_LABEL_LEN: usize = 64;

#[derive(Deserialize)]
pub struct RegisterStart {
    invite: Option<String>,
    step_up: Option<String>,
}

#[derive(Serialize)]
pub struct RegisterOptions {
    options: CreationChallengeResponse,
    ceremony: String,
}

pub async fn register_start(
    State(app): State<Arc<App>>,
    Json(req): Json<RegisterStart>,
) -> Result<Json<RegisterOptions>, ApiError> {
    let user = match (req.step_up, req.invite) {
        (Some(token), None) => step_up(&app, &token)?,
        (None, Some(invite)) => {
            app.keys
                .invite
                .accept::<Invite>(&invite)
                .ok_or(ApiError::Unauthorized)?;
            Uuid::new_v4()
        }
        _ => return Err(ApiError::Unauthorized),
    };
    let exclude: Vec<CredentialID> = credentials::active_passkeys(&app.db, user)
        .await?
        .iter()
        .map(|p| p.cred_id().clone())
        .collect();
    let name = format!("eider-{}", &user.simple().to_string()[..8]);
    let (mut options, state) = app
        .webauthn
        .start_passkey_registration(user, &name, "Eider", Some(exclude))
        .map_err(|e| ApiError::Internal(e.into()))?;
    options.public_key.timeout = Some(REGISTER_TTL.as_millis() as u32);
    let ceremony = app
        .keys
        .ceremony
        .issue(&Ceremony::Register { user, state }, REGISTER_TTL);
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
    let Some(Ceremony::Register { user, state }) = app.keys.ceremony.accept(&req.ceremony) else {
        return Err(ApiError::BadRequest("ceremony"));
    };
    let label = req.label.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL_LEN {
        return Err(ApiError::BadRequest("label"));
    }
    if req.wrapped_dek.is_empty() || req.wrapped_dek.len() > MAX_WRAPPED_LEN {
        return Err(ApiError::BadRequest("wrapped_dek"));
    }
    let passkey = app
        .webauthn
        .finish_passkey_registration(&req.credential, &state)
        .map_err(|_| ApiError::BadRequest("passkey"))?;
    credentials::insert(
        &app.db,
        credentials::NewCredential {
            user_id: user,
            passkey: &passkey,
            wrapped_dek: &req.wrapped_dek,
            label,
        },
    )
    .await?;
    Ok((signed_in(&app, user), Json(Registered { user_id: user })))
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
    let ceremony = app
        .keys
        .ceremony
        .issue(&Ceremony::Login { state }, LOGIN_TTL);
    Ok(Json(LoginOptions { options, ceremony }))
}

#[derive(Deserialize)]
pub struct LoginFinish {
    ceremony: String,
    credential: PublicKeyCredential,
}

#[derive(Serialize)]
pub struct LoggedIn {
    user_id: Uuid,
    #[serde(with = "crate::b64")]
    credential_id: Vec<u8>,
    #[serde(with = "crate::b64")]
    wrapped_dek: Vec<u8>,
}

pub async fn login_finish(
    State(app): State<Arc<App>>,
    Json(req): Json<LoginFinish>,
) -> Result<impl IntoResponse, ApiError> {
    let Some(Ceremony::Login { state }) = app.keys.ceremony.accept(&req.ceremony) else {
        return Err(ApiError::BadRequest("ceremony"));
    };
    let (user, cred_id) = app
        .webauthn
        .identify_discoverable_authentication(&req.credential)
        .map_err(|_| ApiError::Unauthorized)?;
    let active = credentials::active(&app.db, user, cred_id)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    app.webauthn
        .finish_discoverable_authentication_v2(&req.credential, state, &active.passkey)
        .map_err(|_| ApiError::Unauthorized)?;
    let body = LoggedIn {
        user_id: user,
        credential_id: cred_id.to_vec(),
        wrapped_dek: active.wrapped_dek,
    };
    Ok((signed_in(&app, user), Json(body)))
}

pub async fn confirm_start(
    State(app): State<Arc<App>>,
    Session(user): Session,
) -> Result<Json<LoginOptions>, ApiError> {
    let passkeys = credentials::active_passkeys(&app.db, user).await?;
    if passkeys.is_empty() {
        return Err(ApiError::Unauthorized);
    }
    let (options, state) = app
        .webauthn
        .start_passkey_authentication(&passkeys)
        .map_err(|e| ApiError::Internal(e.into()))?;
    let ceremony = app
        .keys
        .ceremony
        .issue(&Ceremony::Confirm { user, state }, LOGIN_TTL);
    Ok(Json(LoginOptions { options, ceremony }))
}

#[derive(Serialize)]
pub struct Confirmed {
    step_up: String,
}

pub async fn confirm_finish(
    State(app): State<Arc<App>>,
    Json(req): Json<LoginFinish>,
) -> Result<Json<Confirmed>, ApiError> {
    let Some(Ceremony::Confirm { user, state }) = app.keys.ceremony.accept(&req.ceremony) else {
        return Err(ApiError::BadRequest("ceremony"));
    };
    let result = app
        .webauthn
        .finish_passkey_authentication(&req.credential, &state)
        .map_err(|_| ApiError::Unauthorized)?;
    credentials::active(&app.db, user, result.cred_id())
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let step_up = app.keys.step_up.issue(&StepUp(user), STEP_UP_TTL);
    Ok(Json(Confirmed { step_up }))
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

#[derive(Deserialize)]
pub struct Revoke {
    step_up: String,
}

pub async fn revoke(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(req): Json<Revoke>,
) -> Result<StatusCode, ApiError> {
    let user = step_up(&app, &req.step_up)?;
    let id = URL_SAFE_NO_PAD
        .decode(id)
        .map_err(|_| ApiError::BadRequest("credential"))?;
    match credentials::revoke(&app.db, user, &id).await? {
        credentials::Revoked::Done => Ok(StatusCode::NO_CONTENT),
        credentials::Revoked::NotFound => Err(ApiError::NotFound),
        credentials::Revoked::LastActive => Err(ApiError::BadRequest("last_passkey")),
    }
}

fn signed_in(app: &App, user: Uuid) -> AppendHeaders<[(axum::http::HeaderName, String); 1]> {
    let token = app.keys.session.issue(&user, SESSION_TTL);
    AppendHeaders([(SET_COOKIE, session_cookie(Some(&token), app.secure_cookie))])
}

fn step_up(app: &App, token: &str) -> Result<Uuid, ApiError> {
    let StepUp(user) = app
        .keys
        .step_up
        .accept(token)
        .ok_or(ApiError::Unauthorized)?;
    Ok(user)
}
