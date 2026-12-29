mod auth;
mod error;
mod relay;
mod sent;
mod static_files;
mod vault;

use std::sync::Arc;

use axum::Router;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{Method, header};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};

pub use error::ApiError;

use crate::app::App;
use crate::auth::{Session, UserId};
use crate::db::credentials;

// Page's own files and own server only, in no other site's frame: vault is open in it.
const POLICY: &str = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; \
     form-action 'self'; frame-ancestors 'none'";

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
        .fallback(static_files::serve)
        .with_state(app)
}

// SameSite alone is not enough against CSRF.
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

// Not checked against database. For handlers whose own statement finds nothing without an active passkey:
// they take one query.
pub struct SessionCookie(pub Session);

impl FromRequestParts<Arc<App>> for SessionCookie {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, ApiError> {
        let session = crate::auth::session(&parts.headers, &app.keys.session);
        session.map(Self).ok_or(ApiError::Unauthorized)
    }
}

// Active passkey needed: deleted user's sessions end at once.
pub struct SignedIn;

impl FromRequestParts<Arc<App>> for SignedIn {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, app: &Arc<App>) -> Result<Self, ApiError> {
        let SessionCookie(session) = SessionCookie::from_request_parts(parts, app).await?;
        if credentials::has_active(&app.db, session.user).await? {
            Ok(Self)
        } else {
            Err(ApiError::Unauthorized)
        }
    }
}

// Why statement did nothing: `why`, unless user is gone.
async fn unless_gone(app: &App, user: UserId, why: ApiError) -> ApiError {
    match credentials::has_active(&app.db, user).await {
        Ok(true) => why,
        Ok(false) => ApiError::Unauthorized,
        Err(e) => e.into(),
    }
}
