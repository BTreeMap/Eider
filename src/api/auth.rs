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
    CreationChallengeResponse, PublicKeyCredential, RegisterPublicKeyCredential,
    RequestChallengeResponse,
};

use super::sent::{BEFORE_SIGN_IN, Sent};
use super::{ApiError, SessionCookie, unless_gone};
use crate::app::App;
use crate::auth::{self, Asserted, Enroll, session_cookie};
use crate::db::credentials;
use crate::token::now_ms;

const MAX_WRAPPED_LEN: usize = 512;
const MAX_LABEL_LEN: usize = 256;

#[derive(Deserialize)]
pub struct RegisterStart {
    invite: Option<String>,
}

#[derive(Serialize)]
pub struct RegisterOptions {
    options: CreationChallengeResponse,
    ceremony: String,
}

// Invite makes new user, fresh session adds passkey to its own.
pub async fn register_start(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Sent(req): Sent<RegisterStart, BEFORE_SIGN_IN>,
) -> Result<Json<RegisterOptions>, ApiError> {
    let (user, enroll, exclude) = match req.invite {
        Some(invite) => {
            let user = auth::new_user(&app.keys.invite, &invite).ok_or(ApiError::Unauthorized)?;
            (user, Enroll::NewUser, Vec::new())
        }
        None => {
            let session =
                auth::session(&headers, &app.keys.session).ok_or(ApiError::Unauthorized)?;
            let theirs = credentials::active_ids(&app.db, session.user).await?;
            if theirs.is_empty() {
                return Err(ApiError::Unauthorized);
            }
            if !session.is_fresh(now_ms()) {
                return Err(ApiError::Reauth);
            }
            (session.user, Enroll::AddPasskey, theirs)
        }
    };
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
    headers: HeaderMap,
    Sent(req): Sent<RegisterFinish, BEFORE_SIGN_IN>,
) -> Result<impl IntoResponse, ApiError> {
    let (user, state, enroll) = auth::registration_state(&app.keys.ceremony, &req.ceremony)
        .ok_or(ApiError::BadRequest("ceremony"))?;
    // New passkey signs nothing, so whoever logged ceremony token could add their own.
    if enroll == Enroll::AddPasskey
        && auth::session(&headers, &app.keys.session).is_none_or(|s| s.user != user)
    {
        return Err(ApiError::Unauthorized);
    }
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
    // Reauth: other account's passkey is refused, session stays.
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
    Sent(req): Sent<LoginFinish, BEFORE_SIGN_IN>,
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
    let login = auth::verify_login(&app.db, &app.webauthn, state, &req.credential, &active).await?;
    let asserted = match login {
        auth::Login::Done(asserted) => asserted,
        auth::Login::NotSigned => return Err(ApiError::Unauthorized),
        auth::Login::Late => return Err(ApiError::BadRequest("ceremony")),
    };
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
    SessionCookie(session): SessionCookie,
) -> Result<Json<Vec<credentials::Listed>>, ApiError> {
    let all = credentials::list(&app.db, session.user).await?;
    if all.iter().all(|c| c.revoked_ms.is_some()) {
        return Err(ApiError::Unauthorized);
    }
    Ok(Json(all))
}

pub async fn revoke(
    State(app): State<Arc<App>>,
    SessionCookie(session): SessionCookie,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !session.is_fresh(now_ms()) {
        return Err(unless_gone(&app, session.user, ApiError::Reauth).await);
    }
    match credentials::revoke(&app.db, session.user, &credential_id(&id)?).await? {
        credentials::Revoked::Done => Ok(StatusCode::NO_CONTENT),
        credentials::Revoked::NotFound => {
            Err(unless_gone(&app, session.user, ApiError::NotFound).await)
        }
        credentials::Revoked::LastActive => Err(ApiError::BadRequest("last_passkey")),
    }
}

#[derive(Deserialize)]
pub struct Rename {
    label: String,
}

// Label gives no access: ordinary session will do.
pub async fn rename(
    State(app): State<Arc<App>>,
    SessionCookie(session): SessionCookie,
    Path(id): Path<String>,
    Sent(req): Sent<Rename>,
) -> Result<StatusCode, ApiError> {
    let label = label(&req.label)?;
    if credentials::rename(&app.db, session.user, &credential_id(&id)?, label).await? {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(unless_gone(&app, session.user, ApiError::NotFound).await)
    }
}

fn credential_id(id: &str) -> Result<Vec<u8>, ApiError> {
    URL_SAFE_NO_PAD
        .decode(id)
        .map_err(|_| ApiError::BadRequest("credential"))
}

fn label(raw: &str) -> Result<&str, ApiError> {
    let label = raw.trim();
    if label.is_empty() || label.len() > MAX_LABEL_LEN {
        return Err(ApiError::BadRequest("label"));
    }
    Ok(label)
}

// Only place that sets session cookie, and it needs verified assertion.
fn signed_in(app: &App, asserted: &Asserted) -> AppendHeaders<[(HeaderName, String); 1]> {
    let token = auth::issue_session(&app.keys.session, asserted);
    AppendHeaders([(SET_COOKIE, session_cookie(Some(&token), app.secure_cookie))])
}
