use std::sync::Arc;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ApiError, Session};
use crate::app::App;
use crate::db::items::{self, Item};

const PAGE_LIMIT: i64 = 200;
const MAX_CIPHERTEXT_LEN: usize = 64 * 1024;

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
    has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<i64>,
}

pub async fn page(
    State(app): State<Arc<App>>,
    Session(user): Session,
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
    let page = items::page(&app.db, user, after, PAGE_LIMIT).await?;
    let seq = page.items.last().map_or(after, |i| i.seq);
    Ok(Json(PageBody {
        cursor: app.keys.cursor.sign(&Cursor { seq }),
        items: page.items,
        has_more: page.has_more,
        total: page.total,
    }))
}

#[derive(Deserialize)]
pub struct PutItem {
    item_id: Uuid,
    version: i32,
    #[serde(with = "crate::b64")]
    ciphertext: Vec<u8>,
}

#[derive(Serialize)]
pub struct Put {
    seq: i64,
}

pub async fn put(
    State(app): State<Arc<App>>,
    Session(user): Session,
    Json(req): Json<PutItem>,
) -> Result<(StatusCode, Json<Put>), ApiError> {
    if req.version < 1 {
        return Err(ApiError::BadRequest("version"));
    }
    if req.ciphertext.is_empty() || req.ciphertext.len() > MAX_CIPHERTEXT_LEN {
        return Err(ApiError::BadRequest("ciphertext"));
    }
    let seq = items::put(&app.db, user, req.item_id, req.version, &req.ciphertext)
        .await?
        .ok_or(ApiError::Conflict)?;
    Ok((StatusCode::CREATED, Json(Put { seq })))
}
