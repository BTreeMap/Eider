mod assets;
mod auth;
mod error;
mod relay;
mod vault;

use std::sync::Arc;

use axum::Router;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, Method, header};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};

pub use error::ApiError;

use crate::app::App;
use crate::auth::UserId;
use crate::db::credentials;
use crate::token::now_ms;

pub fn router(app: Arc<App>) -> Router {
    let api = Router::new()
        .route("/register/start", post(auth::register_start))
        .route("/register/finish", post(auth::register_finish))
        .route("/login/start", post(auth::login_start))
        .route("/login/finish", post(auth::login_finish))
        .route("/logout", post(auth::logout))
        .route("/credentials", get(auth::credentials))
        .route("/credentials/{id}/revoke", post(auth::revoke))
        .route("/credentials/{id}/rename", post(auth::rename))
        .route("/items", get(vault::page).post(vault::put))
        .route("/seal-key", get(relay::seal_key))
        .route("/ddg/loginlink", post(relay::login_link))
        .route("/ddg/login", post(relay::login))
        .route("/ddg/generate", post(relay::generate))
        .route("/ddg/status", post(relay::status))
        .layer(middleware::from_fn_with_state(app.clone(), same_origin));
    Router::new()
        .nest("/api/v1", api)
        .fallback(assets::serve)
        .with_state(app)
}

// Cookie auth needs CSRF defence beyond SameSite; reject foreign writes.
async fn same_origin(
    State(app): State<Arc<App>>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    if req.method() != Method::GET && req.method() != Method::HEAD {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok());
        if origin != Some(app.origin.as_str()) {
            return Err(ApiError::Forbidden);
        }
    }
    Ok(next.run(req).await)
}

pub struct Session(pub UserId);

impl FromRequestParts<Arc<App>> for Session {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, ApiError> {
        signed_in(app, &parts.headers)
            .await
            .map(|s| Session(s.user))
    }
}

// The session cookie alone, unchecked against the database. Only for handlers whose one statement
// requires an active passkey itself (items::page, items::append), so a page and a save are one query.
pub struct SessionCookie(pub UserId);

impl FromRequestParts<Arc<App>> for SessionCookie {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, ApiError> {
        crate::auth::session(&parts.headers, &app.keys.session)
            .map(|s| SessionCookie(s.user))
            .ok_or(ApiError::Unauthorized)
    }
}

// A session counts only while its user has an active passkey, so a deleted user's sessions stop at once.
async fn signed_in(app: &App, headers: &HeaderMap) -> Result<crate::auth::Session, ApiError> {
    let session = crate::auth::session(headers, &app.keys.session).ok_or(ApiError::Unauthorized)?;
    if credentials::has_active(&app.db, session.user).await? {
        Ok(session)
    } else {
        Err(ApiError::Unauthorized)
    }
}

// A session issued within FRESH_TTL; required to add or revoke passkeys.
pub struct FreshSession(pub UserId);

impl FromRequestParts<Arc<App>> for FreshSession {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, ApiError> {
        fresh_user(app, &parts.headers).await.map(FreshSession)
    }
}

async fn fresh_user(app: &App, headers: &HeaderMap) -> Result<UserId, ApiError> {
    let session = signed_in(app, headers).await?;
    session
        .is_fresh(now_ms())
        .then_some(session.user)
        .ok_or(ApiError::Reauth)
}
