use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::ddg::DdgError;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("{0}")]
    BadRequest(&'static str),
    #[error("unauthorized")]
    Unauthorized,
    #[error("reauth")]
    Reauth,
    #[error("forbidden")]
    Forbidden,
    #[error("not_found")]
    NotFound,
    #[error("conflict")]
    Conflict,
    #[error("too_large")]
    TooLarge,
    #[error("rate_limited")]
    RateLimited,
    #[error("upstream")]
    Upstream(Option<u16>),
    #[error("internal")]
    Internal(#[from] anyhow::Error),
}

#[derive(Serialize)]
struct Body {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    upstream_status: Option<u16>,
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        match &e {
            sqlx::Error::Database(d) if d.is_unique_violation() => ApiError::Conflict,
            // PostgreSQL text cannot hold NUL. Label is only text a client can put one in.
            sqlx::Error::Database(d) if d.code().as_deref() == Some("22021") => {
                ApiError::BadRequest("label")
            }
            _ => ApiError::Internal(e.into()),
        }
    }
}

impl From<DdgError> for ApiError {
    fn from(e: DdgError) -> Self {
        match e {
            DdgError::Status(s) => ApiError::Upstream(Some(s.as_u16())),
            DdgError::Transport(t) => {
                tracing::warn!(error = %t, "ddg transport");
                ApiError::Upstream(None)
            }
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match &self {
            ApiError::BadRequest(_) => StatusCode::BAD_REQUEST,
            ApiError::Unauthorized | ApiError::Reauth => StatusCode::UNAUTHORIZED,
            ApiError::Forbidden => StatusCode::FORBIDDEN,
            ApiError::NotFound => StatusCode::NOT_FOUND,
            ApiError::Conflict => StatusCode::CONFLICT,
            ApiError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            ApiError::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            ApiError::Upstream(_) => StatusCode::BAD_GATEWAY,
            ApiError::Internal(e) => {
                tracing::error!(error = format!("{e:#}"), "internal");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        let upstream_status = match &self {
            ApiError::Upstream(s) => *s,
            _ => None,
        };
        let body = Body {
            error: self.to_string(),
            upstream_status,
        };
        (status, Json(body)).into_response()
    }
}
