use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderMap, HeaderName, StatusCode, Uri};
use axum::response::{AppendHeaders, IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "frontend/dist/"]
struct Dist;

const CSP: &str = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

pub async fn serve(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (path, file) = match Dist::get(path) {
        Some(file) if !path.is_empty() => (path, file),
        _ => match Dist::get("index.html") {
            Some(index) => ("index.html", index),
            None => return StatusCode::NOT_FOUND.into_response(),
        },
    };
    let etag = format!(
        "\"{}\"",
        URL_SAFE_NO_PAD.encode(&file.metadata.sha256_hash()[..16])
    );
    let mut common = vec![(ETAG, etag.clone())];
    if let Some(policy) = cache_control(path) {
        common.push((CACHE_CONTROL, policy.to_owned()));
    }
    let common = AppendHeaders(common);
    if headers
        .get(IF_NONE_MATCH)
        .is_some_and(|v| v.as_bytes() == etag.as_bytes())
    {
        return (StatusCode::NOT_MODIFIED, common).into_response();
    }
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let security: [(HeaderName, &str); 4] = [
        (HeaderName::from_static("content-security-policy"), CSP),
        (HeaderName::from_static("x-content-type-options"), "nosniff"),
        (HeaderName::from_static("referrer-policy"), "no-referrer"),
        (
            HeaderName::from_static("cross-origin-opener-policy"),
            "same-origin",
        ),
    ];
    (common, [(CONTENT_TYPE, mime.as_ref())], security, file.data).into_response()
}

// HTML takes CDN and browser defaults; a long-cached page would point at deleted bundles.
fn cache_control(path: &str) -> Option<&'static str> {
    if path.starts_with("assets/") {
        Some("public, max-age=31536000, immutable")
    } else if path.ends_with(".html") {
        None
    } else {
        Some("public, max-age=604800")
    }
}

#[cfg(test)]
mod tests {
    use super::cache_control;

    #[test]
    fn cache_policy() {
        assert_eq!(
            cache_control("assets/index-abc.js"),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(cache_control("favicon.svg"), Some("public, max-age=604800"));
        assert_eq!(
            cache_control("manifest.webmanifest"),
            Some("public, max-age=604800")
        );
        assert_eq!(cache_control("index.html"), None);
    }
}
