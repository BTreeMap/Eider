use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};

use super::{ApiError, SessionCookie};
use crate::app::App;
use crate::db::items::{self, Item, Page};

// A page holds at most PAGE_ROWS rows and about PAGE_BYTES of ciphertext, whichever ends it first.
const PAGE_ROWS: i64 = 1000;
const PAGE_BYTES: i64 = 1 << 20;
// The largest row the client makes, every field at its cap and every character escaped, is about
// 26 KiB (frontend/src/lib/vault.test.ts); the rest is room for fields to come.
const MAX_CIPHERTEXT_LEN: usize = 32 * 1024;

#[derive(Serialize, Deserialize)]
struct Cursor {
    seq: i64,
}

#[derive(Deserialize)]
pub struct PageQuery {
    cursor: Option<String>,
}

#[derive(Serialize)]
pub struct PageBody {
    items: Vec<Item>,
    cursor: String,
    more: bool,
}

pub async fn page(
    State(app): State<Arc<App>>,
    SessionCookie(user): SessionCookie,
    Query(q): Query<PageQuery>,
) -> Result<Json<PageBody>, ApiError> {
    let after = match q.cursor {
        Some(c) => {
            app.keys
                .cursor
                .verify::<Cursor>(&c)
                .ok_or(ApiError::BadRequest("cursor"))?
                .seq
        }
        None => 0,
    };
    let (items, more) = match items::page(&app.db, user, after, PAGE_ROWS, PAGE_BYTES).await? {
        Page::Rows { items, more } => (items, more),
        Page::Unknown => return Err(ApiError::BadRequest("cursor")),
        Page::Inactive => return Err(ApiError::Unauthorized),
    };
    let seq = items.last().map_or(after, |i| i.seq);
    Ok(Json(PageBody {
        cursor: app.keys.cursor.sign(&Cursor { seq }),
        items,
        more,
    }))
}

#[derive(Deserialize)]
pub struct PutItem {
    #[serde(with = "crate::b64")]
    ciphertext: Vec<u8>,
}

pub async fn put(
    State(app): State<Arc<App>>,
    SessionCookie(user): SessionCookie,
    Json(req): Json<PutItem>,
) -> Result<StatusCode, ApiError> {
    if req.ciphertext.is_empty() || req.ciphertext.len() > MAX_CIPHERTEXT_LEN {
        return Err(ApiError::BadRequest("ciphertext"));
    }
    if !items::append(&app.db, user, &req.ciphertext).await? {
        return Err(ApiError::Unauthorized);
    }
    Ok(StatusCode::NO_CONTENT)
}
