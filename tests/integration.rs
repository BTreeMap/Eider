#![cfg(feature = "integration")]

use std::sync::{Arc, Once};
use std::time::Duration;

use axum::body::Body;
use axum::extract::Query;
use axum::http::{Request, StatusCode, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable, Kem, OpModeS, Serializable};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

use eider::app::{App, relay_limiter};
use eider::auth::{Invite, SESSION_TTL, STEP_UP_TTL, StepUp, webauthn};
use eider::db::users;
use eider::ddg::Ddg;
use eider::keys::Keys;
use eider::token::now_ms;

const ORIGIN: &str = "http://localhost:8080";
const SECRET: &[u8] = b"integration-secret-0123456789abcdef";

static SCHEMA: Once = Once::new();

fn database_url() -> String {
    std::env::var("DATABASE_URL").expect("DATABASE_URL")
}

async fn pool() -> PgPool {
    SCHEMA.call_once(|| {
        std::thread::spawn(|| {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let pool = eider::db::connect(&database_url(), 2).await.unwrap();
                eider::db::connect(&database_url(), 2).await.unwrap();
                pool.close().await;
            })
        })
        .join()
        .unwrap();
    });
    PgPool::connect(&database_url()).await.unwrap()
}

struct Harness {
    app: Arc<App>,
    router: Router,
}

impl Harness {
    async fn new() -> Self {
        Self::with_ddg("http://127.0.0.1:9/api/").await
    }

    async fn with_ddg(base: &str) -> Self {
        let origin = ORIGIN.parse().unwrap();
        let app = Arc::new(App {
            db: pool().await,
            keys: Keys::derive(SECRET),
            webauthn: webauthn("localhost", &origin).unwrap(),
            ddg: Ddg::new(base.parse().unwrap()),
            relay_limit: relay_limiter(),
            origin: ORIGIN.into(),
            secure_cookie: false,
        });
        let router = eider::api::router(app.clone());
        Self { app, router }
    }

    async fn user(&self) -> (Uuid, String) {
        let id = Uuid::new_v4();
        let mut conn = self.app.db.acquire().await.unwrap();
        let recovery = users::Recovery {
            verifier: blake3::hash(b"recovery-auth-key").as_bytes().to_vec(),
            wrapped_dek: vec![9; 40],
        };
        users::create(&mut conn, id, &recovery).await.unwrap();
        let cookie = format!(
            "eider_session={}",
            self.app.keys.session.issue(&id, SESSION_TTL)
        );
        (id, cookie)
    }

    async fn call(
        &self,
        method: &str,
        uri: &str,
        cookie: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::ORIGIN, ORIGIN);
        if let Some(c) = cookie {
            req = req.header(header::COOKIE, c);
        }
        let body = match body {
            Some(v) => {
                req = req.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let res = self
            .router
            .clone()
            .oneshot(req.body(body).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, value)
    }

    fn seal(&self, path: &str, msg: Value) -> (String, [u8; 32]) {
        let key = &self.app.keys.seal;
        let pk = <X25519HkdfSha256 as Kem>::PublicKey::from_bytes(&key.public).unwrap();
        let (enc, mut ctx) = hpke::setup_sender::<AesGcm256, HkdfSha256, X25519HkdfSha256>(
            &OpModeS::Base,
            &pk,
            b"eider relay v1",
        )
        .unwrap();
        let aad = [key.kid.as_bytes(), b"\0", path.as_bytes()].concat();
        let ct = ctx.seal(msg.to_string().as_bytes(), &aad).unwrap();
        let mut reply = [0; 32];
        ctx.export(b"eider reply v1", &mut reply).unwrap();
        let body = [enc.to_bytes().as_slice(), &ct].concat();
        (
            format!("{}.{}", key.kid, URL_SAFE_NO_PAD.encode(body)),
            reply,
        )
    }
}

#[tokio::test]
async fn schema_is_append_only() {
    let h = Harness::new().await;
    let (user, cookie) = h.user().await;
    let item = Uuid::new_v4();
    let (s, _) = h
        .call(
            "POST",
            "/api/v1/items",
            Some(&cookie),
            Some(json!({"item_id": item, "version": 1, "ciphertext": "AAAA"})),
        )
        .await;
    assert_eq!(s, StatusCode::CREATED);
    for sql in [
        "UPDATE items SET version = 2 WHERE user_id = $1",
        "DELETE FROM items WHERE user_id = $1",
        "DELETE FROM users WHERE id = $1",
    ] {
        let err = sqlx::query(sql).bind(user).execute(&h.app.db).await;
        assert!(err.is_err(), "{sql} must fail");
    }
    assert!(
        sqlx::query("TRUNCATE items")
            .execute(&h.app.db)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn items_version_chain() {
    let h = Harness::new().await;
    let (_, cookie) = h.user().await;
    let item = Uuid::new_v4();
    let put = |v: i32| json!({"item_id": item, "version": v, "ciphertext": "AQID"});
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(2)))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(1)))
            .await
            .0,
        StatusCode::CREATED
    );
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(1)))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(2)))
            .await
            .0,
        StatusCode::CREATED
    );
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(4)))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        h.call("POST", "/api/v1/items", Some(&cookie), Some(put(0)))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn items_sync_pages_and_total() {
    let h = Harness::new().await;
    let (_, cookie) = h.user().await;
    let (_, other) = h.user().await;
    for _ in 0..450 {
        let body = json!({"item_id": Uuid::new_v4(), "version": 1, "ciphertext": "AQID"});
        assert_eq!(
            h.call("POST", "/api/v1/items", Some(&cookie), Some(body))
                .await
                .0,
            StatusCode::CREATED
        );
    }
    h.call(
        "POST",
        "/api/v1/items",
        Some(&other),
        Some(json!({"item_id": Uuid::new_v4(), "version": 1, "ciphertext": "AQID"})),
    )
    .await;

    let mut uri = "/api/v1/items".to_owned();
    let mut seen = 0;
    let cursor = loop {
        let (s, page) = h.call("GET", &uri, Some(&cookie), None).await;
        assert_eq!(s, StatusCode::OK);
        seen += page["items"].as_array().unwrap().len();
        let cursor = page["cursor"].as_str().unwrap().to_owned();
        if !page["has_more"].as_bool().unwrap() {
            assert_eq!(page["total"], json!(450));
            break cursor;
        }
        assert!(page.get("total").is_none());
        uri = format!("/api/v1/items?cursor={cursor}");
    };
    assert_eq!(seen, 450);

    let (_, page) = h
        .call(
            "GET",
            &format!("/api/v1/items?cursor={cursor}"),
            Some(&cookie),
            None,
        )
        .await;
    assert_eq!(page["items"], json!([]));
    assert_eq!(page["cursor"], json!(cursor));
    assert_eq!(page["total"], json!(450));

    let (s, _) = h
        .call("GET", "/api/v1/items?cursor=forged", Some(&cookie), None)
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn auth_boundaries() {
    let h = Harness::new().await;
    assert_eq!(
        h.call("GET", "/api/v1/items", None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call("GET", "/api/v1/me", Some("eider_session=forged"), None)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call("POST", "/api/v1/register/start", None, Some(json!({})))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );

    let invite = h.app.keys.invite.issue(&Invite, Duration::from_secs(60));
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/register/start",
            None,
            Some(json!({"invite": invite})),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(body["options"]["publicKey"]["challenge"].is_string());
    assert_eq!(body["options"]["publicKey"]["timeout"], json!(120_000));
    assert!(body["ceremony"].is_string());

    let (s, body) = h
        .call("POST", "/api/v1/login/start", None, Some(json!({})))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(body["options"]["publicKey"]["challenge"].is_string());

    let req = Request::builder()
        .method("POST")
        .uri("/api/v1/login/start")
        .header(header::ORIGIN, "https://evil.example")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        h.router.clone().oneshot(req).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn recovery_requires_key() {
    let h = Harness::new().await;
    let (user, _) = h.user().await;
    let wrong = json!({"user_id": user, "auth_key": URL_SAFE_NO_PAD.encode(b"wrong")});
    assert_eq!(
        h.call("POST", "/api/v1/recover/start", None, Some(wrong))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let right = json!({"user_id": user, "auth_key": URL_SAFE_NO_PAD.encode(b"recovery-auth-key")});
    let (s, body) = h
        .call("POST", "/api/v1/recover/start", None, Some(right))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        body["recovery_wrapped_dek"],
        json!(URL_SAFE_NO_PAD.encode([9u8; 40]))
    );
}

async fn mock_ddg() -> String {
    async fn login(Query(q): Query<Value>) -> Result<Json<Value>, StatusCode> {
        (q["otp"] == "one two three" && q["user"] == "alice")
            .then(|| {
                Json(json!({"status": "authenticated", "token": "session-token", "user": "alice"}))
            })
            .ok_or(StatusCode::UNAUTHORIZED)
    }
    async fn dashboard(h: axum::http::HeaderMap) -> Result<Json<Value>, StatusCode> {
        (h[header::AUTHORIZATION] == "Bearer session-token")
            .then(|| Json(json!({"user": {"access_token": "access", "cohort": "c", "email": "a@example.com", "username": "alice"}})))
            .ok_or(StatusCode::UNAUTHORIZED)
    }
    async fn generate(h: axum::http::HeaderMap) -> Result<Json<Value>, StatusCode> {
        (h[header::AUTHORIZATION] == "Bearer access")
            .then(|| Json(json!({"address": "quiet-river-duck"})))
            .ok_or(StatusCode::UNAUTHORIZED)
    }
    async fn status(Query(q): Query<Value>) -> Result<Json<Value>, StatusCode> {
        (q["address"] == "quiet-river-duck")
            .then(|| Json(json!({"active": true})))
            .ok_or(StatusCode::NOT_FOUND)
    }
    let router = Router::new()
        .route("/api/auth/loginlink", get(|| async { Json(json!({})) }))
        .route("/api/auth/login", get(login))
        .route("/api/email/dashboard", get(dashboard))
        .route("/api/email/addresses", post(generate).get(status));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{addr}/api/")
}

fn open_reply(reply: &[u8; 32], sealed: &str) -> Value {
    use aes_gcm::aead::{Aead, KeyInit};
    let bytes = URL_SAFE_NO_PAD.decode(sealed).unwrap();
    let (nonce, ct) = bytes.split_at(12);
    let pt = aes_gcm::Aes256Gcm::new(&(*reply).into())
        .decrypt(&aes_gcm::Nonce::try_from(nonce).unwrap(), ct)
        .unwrap();
    serde_json::from_slice(&pt).unwrap()
}

#[tokio::test]
async fn relay_round_trip() {
    let h = Harness::with_ddg(&mock_ddg().await).await;
    let (_, cookie) = h.user().await;
    let c = Some(cookie.as_str());

    let (s, body) = h.call("GET", "/api/v1/seal-key", None, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body["kid"], json!(h.app.keys.seal.kid));

    let (s, _) = h
        .call(
            "POST",
            "/api/v1/ddg/loginlink",
            c,
            Some(json!({"username": "alice"})),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = h
        .call(
            "POST",
            "/api/v1/ddg/loginlink",
            c,
            Some(json!({"username": "a&b=c"})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (sealed, reply) = h.seal(
        "/api/v1/ddg/login",
        json!({"ts": now_ms(), "otp": " one  two three "}),
    );
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/login",
            c,
            Some(json!({"username": "alice", "sealed": sealed})),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let account = open_reply(&reply, body["sealed"].as_str().unwrap());
    assert_eq!(account["access_token"], "access");
    assert_eq!(account["email"], "a@example.com");

    let (sealed, _) = h.seal(
        "/api/v1/ddg/generate",
        json!({"ts": now_ms(), "token": "access"}),
    );
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            c,
            Some(json!({"sealed": sealed})),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body["address"], "quiet-river-duck");

    let (sealed, _) = h.seal(
        "/api/v1/ddg/status",
        json!({"ts": now_ms(), "token": "access"}),
    );
    let body = json!({"address": "quiet-river-duck@duck.com", "sealed": sealed});
    assert_eq!(
        h.call("POST", "/api/v1/ddg/status", c, Some(body)).await.1,
        json!({"active": true})
    );
    let (sealed, _) = h.seal(
        "/api/v1/ddg/status",
        json!({"ts": now_ms(), "token": "access"}),
    );
    let body = json!({"address": "someone-else", "sealed": sealed});
    assert_eq!(
        h.call("POST", "/api/v1/ddg/status", c, Some(body)).await.1,
        json!({"active": null})
    );

    let (sealed, _) = h.seal(
        "/api/v1/ddg/generate",
        json!({"ts": now_ms(), "token": "wrong"}),
    );
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            c,
            Some(json!({"sealed": sealed})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_GATEWAY);
    assert_eq!(body["upstream_status"], json!(401));
}

#[tokio::test]
async fn relay_rejects_bad_envelopes() {
    let h = Harness::new().await;
    let (_, cookie) = h.user().await;
    let c = Some(cookie.as_str());

    let (sealed, _) = h.seal(
        "/api/v1/ddg/generate",
        json!({"ts": now_ms() - 600_000, "token": "t"}),
    );
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            c,
            Some(json!({"sealed": sealed})),
        )
        .await;
    assert_eq!(
        (s, body["error"].as_str()),
        (StatusCode::BAD_REQUEST, Some("stale"))
    );

    let (sealed, _) = h.seal("/api/v1/ddg/login", json!({"ts": now_ms(), "token": "t"}));
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            c,
            Some(json!({"sealed": sealed})),
        )
        .await;
    assert_eq!(
        (s, body["error"].as_str()),
        (StatusCode::BAD_REQUEST, Some("sealed"))
    );

    let (s, body) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            c,
            Some(json!({"sealed": "oldkid.AAAA"})),
        )
        .await;
    assert_eq!(
        (s, body["error"].as_str()),
        (StatusCode::BAD_REQUEST, Some("unknown_kid"))
    );

    let (s, _) = h
        .call(
            "POST",
            "/api/v1/ddg/generate",
            None,
            Some(json!({"sealed": "x"})),
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn html_revalidates_by_etag() {
    let h = Harness::new().await;
    let get = |etag: Option<&str>| {
        let mut req = Request::builder().uri("/index.html");
        if let Some(e) = etag {
            req = req.header(header::IF_NONE_MATCH, e);
        }
        h.router.clone().oneshot(req.body(Body::empty()).unwrap())
    };
    let res = get(None).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(res.headers().get(header::CACHE_CONTROL).is_none());
    let etag = res.headers()[header::ETAG].to_str().unwrap().to_owned();
    assert_eq!(
        get(Some(&etag)).await.unwrap().status(),
        StatusCode::NOT_MODIFIED
    );
    assert_eq!(
        get(Some("\"stale\"")).await.unwrap().status(),
        StatusCode::OK
    );
}

async fn add_credential(h: &Harness, user: Uuid, id: &[u8]) {
    sqlx::query(
        "INSERT INTO credentials (id, user_id, passkey, wrapped_dek, label) VALUES ($1, $2, '{}', '\\x00', 'test')",
    )
    .bind(id)
    .bind(user)
    .execute(&h.app.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn last_passkey_cannot_be_revoked() {
    use eider::db::credentials::{Revoked, revoke};
    let h = Harness::new().await;
    let (user, _) = h.user().await;
    let (other, _) = h.user().await;
    let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
    add_credential(&h, user, &a).await;
    add_credential(&h, user, &b).await;

    assert!(matches!(
        revoke(&h.app.db, other, &a).await.unwrap(),
        Revoked::NotFound
    ));
    assert!(matches!(
        revoke(&h.app.db, user, &a).await.unwrap(),
        Revoked::Done
    ));
    assert!(matches!(
        revoke(&h.app.db, user, &a).await.unwrap(),
        Revoked::NotFound
    ));
    assert!(matches!(
        revoke(&h.app.db, user, &b).await.unwrap(),
        Revoked::LastActive
    ));
}

#[tokio::test]
async fn concurrent_revokes_keep_one_passkey() {
    use eider::db::credentials::{Revoked, revoke};
    let h = Harness::new().await;
    for _ in 0..50 {
        let (user, _) = h.user().await;
        let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
        add_credential(&h, user, &a).await;
        add_credential(&h, user, &b).await;
        let (ra, rb) = tokio::join!(revoke(&h.app.db, user, &a), revoke(&h.app.db, user, &b));
        let done = [ra.unwrap(), rb.unwrap()]
            .iter()
            .filter(|r| matches!(r, Revoked::Done))
            .count();
        assert_eq!(done, 1);
    }
}

#[tokio::test]
async fn items_full_page_is_last() {
    let h = Harness::new().await;
    let (user, cookie) = h.user().await;
    sqlx::query(
        "INSERT INTO items (user_id, item_id, version, ciphertext)
         SELECT $1, gen_random_uuid(), 1, '\\x01' FROM generate_series(1, 200)",
    )
    .bind(user)
    .execute(&h.app.db)
    .await
    .unwrap();
    let (_, page) = h.call("GET", "/api/v1/items", Some(&cookie), None).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 200);
    assert_eq!(page["has_more"], json!(false));
    assert_eq!(page["total"], json!(200));
}

#[tokio::test]
async fn passkey_changes_need_step_up() {
    let h = Harness::new().await;
    let (user, cookie) = h.user().await;
    let (other, _) = h.user().await;
    let step_up = |u: Uuid| h.app.keys.step_up.issue(&StepUp(u), STEP_UP_TTL);
    let session_token = cookie.strip_prefix("eider_session=").unwrap().to_owned();
    let register =
        |body: Value| h.call("POST", "/api/v1/register/start", Some(&cookie), Some(body));

    assert_eq!(register(json!({})).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        register(json!({"step_up": session_token})).await.0,
        StatusCode::UNAUTHORIZED
    );
    let invite = h.app.keys.invite.issue(&Invite, Duration::from_secs(60));
    assert_eq!(
        register(json!({"step_up": step_up(user), "invite": invite}))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let (s, body) = register(json!({"step_up": step_up(user)})).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        body["options"]["publicKey"]["user"]["id"],
        json!(URL_SAFE_NO_PAD.encode(user.as_bytes()))
    );

    let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
    add_credential(&h, user, &a).await;
    add_credential(&h, user, &b).await;
    let uri = format!("/api/v1/credentials/{}/revoke", URL_SAFE_NO_PAD.encode(a));
    assert_ne!(
        h.call("POST", &uri, Some(&cookie), None).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        h.call(
            "POST",
            &uri,
            Some(&cookie),
            Some(json!({"step_up": session_token}))
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call("POST", &uri, None, Some(json!({"step_up": step_up(other)})))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        h.call("POST", &uri, None, Some(json!({"step_up": step_up(user)})))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    let last = format!("/api/v1/credentials/{}/revoke", URL_SAFE_NO_PAD.encode(b));
    let (s, body) = h
        .call("POST", &last, None, Some(json!({"step_up": step_up(user)})))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], json!("last_passkey"));
}

#[tokio::test]
async fn confirm_requires_session_and_passkey() {
    let h = Harness::new().await;
    let (_, cookie) = h.user().await;
    assert_eq!(
        h.call("POST", "/api/v1/confirm/start", None, Some(json!({})))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call(
            "POST",
            "/api/v1/confirm/start",
            Some(&cookie),
            Some(json!({}))
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let (_, login) = h
        .call("POST", "/api/v1/login/start", None, Some(json!({})))
        .await;
    let (s, body) = h
        .call(
            "POST",
            "/api/v1/confirm/finish",
            None,
            Some(json!({"ceremony": login["ceremony"], "credential": {
                "id": "AA", "rawId": "AA", "type": "public-key", "extensions": {},
                "response": {"authenticatorData": "AA", "clientDataJSON": "AA", "signature": "AA", "userHandle": null}
            }})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], json!("ceremony"));
}
