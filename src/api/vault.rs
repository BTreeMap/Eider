use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::http::header::CONTENT_TYPE;
use axum::response::IntoResponse;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};

use super::sent::Sent;
use super::{ApiError, SessionCookie};
use crate::app::App;
use crate::db::items::{self, Page};

// Page ends at whichever comes first.
const PAGE_ROWS: i64 = 1000;
const PAGE_BYTES: i64 = 1 << 20;
// Largest row of client is about 26 KiB (frontend/src/lib/vault.test.ts), rest is room for new fields.
const MAX_CIPHERTEXT_LEN: usize = 32 * 1024;

#[derive(Serialize, Deserialize)]
struct Cursor {
    seq: i64,
}

#[derive(Deserialize)]
pub struct PageQuery {
    cursor: Option<String>,
}

// {"items":[{"ciphertext":"..."}],"cursor":"...","more":false}
// Base64 needs no escapes. Serde would look for them in every byte: third of all work for new device's vault.
fn page_body(ciphertexts: &[Vec<u8>], cursor: &str, more: bool) -> String {
    let mut body = String::from(r#"{"items":["#);
    for (i, ciphertext) in ciphertexts.iter().enumerate() {
        body.push_str(if i > 0 { "," } else { "" });
        body.push_str(r#"{"ciphertext":""#);
        URL_SAFE_NO_PAD.encode_string(ciphertext, &mut body);
        body.push_str(r#""}"#);
    }
    body + &format!(r#"],"cursor":"{cursor}","more":{more}}}"#)
}

pub async fn page(
    State(app): State<Arc<App>>,
    SessionCookie(session): SessionCookie,
    Query(q): Query<PageQuery>,
) -> Result<impl IntoResponse, ApiError> {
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
    match items::page(&app.db, session.user, after, PAGE_ROWS, PAGE_BYTES).await? {
        Page::Rows {
            ciphertexts,
            last,
            more,
        } => {
            let cursor = app.keys.cursor.sign(&Cursor { seq: last });
            let json = [(CONTENT_TYPE, "application/json")];
            Ok((json, page_body(&ciphertexts, &cursor, more)))
        }
        Page::Unknown => Err(ApiError::BadRequest("cursor")),
        Page::Inactive => Err(ApiError::Unauthorized),
    }
}

#[derive(Deserialize)]
pub struct PutItem {
    #[serde(with = "crate::b64")]
    ciphertext: Vec<u8>,
}

pub async fn put(
    State(app): State<Arc<App>>,
    SessionCookie(session): SessionCookie,
    Sent(req): Sent<PutItem>,
) -> Result<StatusCode, ApiError> {
    if req.ciphertext.is_empty() || req.ciphertext.len() > MAX_CIPHERTEXT_LEN {
        return Err(ApiError::BadRequest("ciphertext"));
    }
    if !items::append(&app.db, session.user, &req.ciphertext).await? {
        return Err(ApiError::Unauthorized);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_page_is_json() {
        for (rows, expected) in [
            (vec![], json!([])),
            (vec![vec![0xfb, 0xff]], json!([{"ciphertext": "-_8"}])),
            (
                vec![vec![1], vec![]],
                json!([{"ciphertext": "AQ"}, {"ciphertext": ""}]),
            ),
        ] {
            let body: serde_json::Value =
                serde_json::from_str(&page_body(&rows, "c_-1", true)).unwrap();
            assert_eq!(
                body,
                json!({"items": expected, "cursor": "c_-1", "more": true})
            );
        }
    }
}
