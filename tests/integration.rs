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

use authenticator::{Authenticator, DOMAIN, ORIGIN, PRESENT, VERIFIED};
use eider::app::{App, RelayLimit};
use eider::auth::{FRESH_TTL, Invite, PROMPT, UserId, session_for_tests, webauthn};
use eider::ddg::Ddg;
use eider::keys::Keys;
use eider::token::now_ms;

mod authenticator;
mod relay;

const SECRET: &[u8] = b"integration-secret-0123456789abcdef";

static SCHEMA: Once = Once::new();

// Whole-table lock waits for open transactions, later writes queue behind it.
// Test that keeps transaction open, or locks table, holds this: else waits on itself.
static TABLES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        Self::over(pool().await, base)
    }

    fn over(db: PgPool, base: &str) -> Self {
        let origin = ORIGIN.parse().unwrap();
        let app = Arc::new(App {
            db,
            keys: Keys::derive(SECRET),
            webauthn: webauthn("localhost", &origin).unwrap(),
            ddg: Ddg::new(base.parse().unwrap()),
            relay_limit: RelayLimit::default(),
            origin: ORIGIN.into(),
            secure_cookie: false,
        });
        let router = eider::api::router(app.clone());
        Self { app, router }
    }

    fn cookie(&self, user: Uuid, iat: u64) -> String {
        let token = session_for_tests(&self.app.keys.session, user, iat);
        format!("eider_session={token}")
    }

    fn user(&self) -> (Uuid, String) {
        let id = Uuid::new_v4();
        (id, self.cookie(id, now_ms()))
    }

    // Session counts only while user has passkey.
    async fn member(&self) -> (Uuid, String) {
        let (id, cookie) = self.user();
        add_credential(self, id, Uuid::new_v4().as_bytes()).await;
        (id, cookie)
    }

    fn stale_cookie(&self, user: Uuid) -> String {
        self.cookie(user, now_ms() - FRESH_TTL.as_millis() as u64 - 1)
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

// Counted on wire, where pool that tests its connections first and query for each row both show.
#[tokio::test]
async fn requests_ask_the_database_no_more_than_they_must() {
    let direct = Harness::new().await;
    let (url, done) = relay::start(&direct.app.db).await;
    let db = eider::db::connect(&url, 1).await.unwrap();
    let h = Harness::over(db, "http://127.0.0.1:9/api/");

    let passkey = Authenticator::new();
    let (join, _) = h.join(&passkey).await;
    let before = done.statements();
    let (_, joined) = h.call("POST", REGISTER, None, Some(join)).await;
    assert_eq!(done.statements() - before, 1, "{REGISTER}");
    let user = joined["user_id"].as_str().unwrap().parse().unwrap();
    let cookie = h.cookie(user, now_ms());
    let second = Uuid::new_v4().into_bytes();
    add_credential(&direct, user, &second).await;
    let second = format!("/api/v1/credentials/{}", URL_SAFE_NO_PAD.encode(second));

    let invite = h.app.keys.invite.issue(&Invite, Duration::from_secs(60));
    let answer = h.sign_in(&passkey, user).await;
    let cases = [
        ("GET", "/api/v1/items".to_owned(), None, 1),
        (
            "POST",
            "/api/v1/items".into(),
            Some(json!({"ciphertext": "AQ"})),
            1,
        ),
        ("GET", "/api/v1/credentials".into(), None, 1),
        (
            "POST",
            format!("{second}/rename"),
            Some(json!({"label": "Laptop"})),
            1,
        ),
        ("POST", format!("{second}/revoke"), None, 1),
        ("POST", "/api/v1/register/start".into(), Some(json!({})), 1),
        (
            "POST",
            "/api/v1/register/start".into(),
            Some(json!({"invite": invite})),
            0,
        ),
        ("POST", "/api/v1/login/start".into(), None, 0),
        // Who does not hold passkey must not make it write.
        ("POST", LOGIN.into(), Some(answer), 2),
        ("POST", "/api/v1/logout".into(), None, 0),
        ("GET", "/api/v1/seal-key".into(), None, 0),
    ];
    for (method, uri, body, expected) in cases {
        let before = done.statements();
        let (status, answer) = h.call(method, &uri, Some(&cookie), body).await;
        assert!(status.is_success(), "{method} {uri}: {status} {answer}");
        assert_eq!(done.statements() - before, expected, "{method} {uri}");
    }

    // Sqlx asks a connection that comes back if it still works. It must not ask before use, too.
    let before = done.turns();
    for _ in 0..20 {
        let (status, _) = h.call("GET", "/api/v1/items", Some(&cookie), None).await;
        assert_eq!(status, StatusCode::OK);
    }
    let turns = done.turns() - before;
    assert!((39..=41).contains(&turns), "{turns} turns for 20 requests");
}

#[tokio::test]
async fn schema_is_append_only() {
    let _tables = TABLES.lock().await;
    let h = Harness::new().await;
    let (user, cookie) = h.member().await;
    let (s, _) = h
        .call(
            "POST",
            "/api/v1/items",
            Some(&cookie),
            Some(json!({"ciphertext": "AAAA"})),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    for sql in [
        "UPDATE items SET ciphertext = '\\x00' WHERE user_id = $1",
        "DELETE FROM items WHERE user_id = $1",
        "DELETE FROM credentials WHERE user_id = $1",
    ] {
        let err = sqlx::query(sql).bind(user).execute(&h.app.db).await;
        assert!(err.is_err(), "{sql} must fail");
    }
    for sql in ["TRUNCATE items", "TRUNCATE credentials"] {
        let err = sqlx::query(sql).execute(&h.app.db).await;
        assert!(err.is_err(), "{sql} must fail");
    }
}

#[tokio::test]
async fn items_append_in_order() {
    let h = Harness::new().await;
    let (_, cookie) = h.member().await;
    for ciphertext in ["AQ", "Ag", "Aw"] {
        let body = json!({ "ciphertext": ciphertext });
        let (s, _) = h
            .call("POST", "/api/v1/items", Some(&cookie), Some(body))
            .await;
        assert_eq!(s, StatusCode::NO_CONTENT);
    }
    let empty = json!({ "ciphertext": "" });
    let (s, _) = h
        .call("POST", "/api/v1/items", Some(&cookie), Some(empty))
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (_, page) = h.call("GET", "/api/v1/items", Some(&cookie), None).await;
    let rows = page["items"].as_array().unwrap();
    let order: Vec<_> = rows.iter().map(|r| r["ciphertext"].clone()).collect();
    assert_eq!(order, [json!("AQ"), json!("Ag"), json!("Aw")]);
    assert!(
        rows.iter().all(|r| r.get("seq").is_none()),
        "seq stays server-side"
    );
    assert_eq!(page["more"], json!(false));
}

// Straight into table, for volume. App goes through items::append.
async fn seed(h: &Harness, user: Uuid, n: i32, bytes: i32) {
    sqlx::query(
        "INSERT INTO items (user_id, ciphertext)
         SELECT $1, decode(repeat('01', $3), 'hex') FROM generate_series(1, $2)",
    )
    .bind(user)
    .bind(n)
    .bind(bytes)
    .execute(&h.app.db)
    .await
    .unwrap();
}

// (rows of each page, last cursor)
async fn pages(h: &Harness, cookie: &str, mut cursor: Option<String>) -> (Vec<usize>, String) {
    let mut sizes = Vec::new();
    loop {
        let uri = cursor.map_or("/api/v1/items".to_owned(), |c| {
            format!("/api/v1/items?cursor={c}")
        });
        let (s, page) = h.call("GET", &uri, Some(cookie), None).await;
        assert_eq!(s, StatusCode::OK);
        sizes.push(page["items"].as_array().unwrap().len());
        cursor = Some(page["cursor"].as_str().unwrap().to_owned());
        if page["more"] == json!(false) {
            return (sizes, cursor.unwrap());
        }
        assert_eq!(page["more"], json!(true));
    }
}

#[tokio::test]
async fn items_sync_pages() {
    let h = Harness::new().await;
    let (user, cookie) = h.member().await;
    let (other, _) = h.member().await;
    seed(&h, user, 1000, 1).await;
    seed(&h, other, 1, 1).await;
    seed(&h, user, 1000, 1).await;
    let (sizes, cursor) = pages(&h, &cookie, None).await;
    assert_eq!(sizes, [1000, 1000], "a full last page says no more");

    let (sizes, again) = pages(&h, &cookie, Some(cursor.clone())).await;
    assert_eq!(
        (sizes, &again),
        (vec![0], &cursor),
        "nothing new keeps the cursor"
    );
    let body = json!({"ciphertext": "AQID"});
    let (s, _) = h
        .call("POST", "/api/v1/items", Some(&cookie), Some(body))
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(pages(&h, &cookie, Some(cursor)).await.0, [1]);

    let (s, body) = h
        .call("GET", "/api/v1/items?cursor=forged", Some(&cookie), None)
        .await;
    assert_eq!(
        (s, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("cursor"))
    );
}

#[tokio::test]
async fn items_page_stops_at_a_mebibyte() {
    let h = Harness::new().await;
    let (user, cookie) = h.member().await;
    seed(&h, user, 40, 32 * 1024).await;
    assert_eq!(pages(&h, &cookie, None).await.0, [32, 8]);

    let row = |n: usize| Some(json!({ "ciphertext": URL_SAFE_NO_PAD.encode(vec![1u8; n]) }));
    let (s, _) = h
        .call("POST", "/api/v1/items", Some(&cookie), row(32 * 1024))
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, body) = h
        .call("POST", "/api/v1/items", Some(&cookie), row(32 * 1024 + 1))
        .await;
    assert_eq!(
        (s, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("ciphertext"))
    );
}

// After restore device is ahead of server: it must load vault again. Foreign cursor is refused alike.
#[tokio::test]
async fn items_refuse_a_cursor_whose_row_is_gone() {
    let h = Harness::new().await;
    let (user, cookie) = h.member().await;
    let (_, other) = h.member().await;
    seed(&h, user, 3, 1).await;
    let (_, cursor) = pages(&h, &cookie, None).await;
    let uri = format!("/api/v1/items?cursor={cursor}");
    let (s, body) = h.call("GET", &uri, Some(&other), None).await;
    assert_eq!(
        (s, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("cursor"))
    );

    let mut tx = h.app.db.begin().await.unwrap();
    sqlx::query("SELECT set_config('eider.purge', $1, true)")
        .bind(user.to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("DELETE FROM items WHERE user_id = $1 AND seq = (SELECT max(seq) FROM items WHERE user_id = $1)")
        .bind(user)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let (s, body) = h.call("GET", &uri, Some(&cookie), None).await;
    assert_eq!(
        (s, &body["error"]),
        (StatusCode::BAD_REQUEST, &json!("cursor"))
    );
    assert_eq!(pages(&h, &cookie, None).await.0, [2]);
}

async fn lock_waited(db: &PgPool, user: Uuid) {
    for _ in 0..500 {
        let waiting: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                            AND ((classid::bigint << 32) | objid::bigint) = uuid_hash_extended($1, 0))",
        )
        .bind(user)
        .fetch_one(db)
        .await
        .unwrap();
        if waiting {
            return;
        }
        sqlx::query("SELECT pg_sleep(0.01)")
            .execute(db)
            .await
            .unwrap();
    }
    panic!("no append waited on the lock");
}

// Rows of next page, and place of its last one.
async fn rows_after(db: &PgPool, user: Uuid, after: i64) -> (Vec<Vec<u8>>, i64) {
    match eider::db::items::page(db, UserId::for_tests(user), after, 7, i64::MAX)
        .await
        .unwrap()
    {
        eider::db::items::Page::Rows {
            ciphertexts, last, ..
        } => (ciphertexts, last),
        refused => panic!("{refused:?}"),
    }
}

// Plain insert draws seq early and can show after later one, behind cursor that passed it.
#[tokio::test]
async fn appends_show_in_seq_order() {
    let _tables = TABLES.lock().await;
    use eider::db::items::append;
    let h = Harness::new().await;
    let db = &h.app.db;
    let (user, _) = h.member().await;
    let id = UserId::for_tests(user);
    let plain = "INSERT INTO items (user_id, ciphertext) VALUES ($1, '\\x01')";
    const NONE: [Vec<u8>; 0] = [];

    let mut slow = db.begin().await.unwrap();
    sqlx::query(plain)
        .bind(user)
        .execute(&mut *slow)
        .await
        .unwrap();
    sqlx::query(plain).bind(user).execute(db).await.unwrap();
    let (rows, seen) = rows_after(db, user, 0).await;
    assert_eq!(rows.len(), 1);
    slow.commit().await.unwrap();
    assert_eq!(
        rows_after(db, user, seen).await,
        (NONE.to_vec(), seen),
        "the earlier row is behind the cursor"
    );
    let (rows, cursor) = rows_after(db, user, 0).await;
    assert_eq!(rows.len(), 2);
    let mut slow = db.begin().await.unwrap();
    assert!(append(&mut *slow, id, b"\x01").await.unwrap());
    let fast = tokio::spawn({
        let db = db.clone();
        async move { append(&db, id, b"\x02").await.unwrap() }
    });
    lock_waited(db, user).await;
    assert_eq!(rows_after(db, user, cursor).await.0, NONE);
    slow.commit().await.unwrap();
    assert!(fast.await.unwrap());
    assert_eq!(
        rows_after(db, user, cursor).await.0,
        [b"\x01", b"\x02"],
        "the waiting append drew the later seq"
    );
}

async fn catch_up(db: &PgPool, user: Uuid, seen: &mut Vec<Vec<u8>>, cursor: &mut i64) {
    loop {
        let (page, last) = rows_after(db, user, *cursor).await;
        if page.is_empty() {
            return;
        }
        seen.extend(page);
        *cursor = last;
    }
}

// Some writers hold transaction open. Reader must end with every row once, in seq order.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_appends_leave_no_gaps() {
    use eider::db::items::append;
    let h = Harness::new().await;
    let db = h.app.db.clone();
    let (user, _) = h.member().await;
    let id = UserId::for_tests(user);
    let cache: i64 = sqlx::query_scalar(
        "SELECT seqcache FROM pg_sequence WHERE seqrelid = pg_get_serial_sequence('items', 'seq')::regclass",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(cache, 1, "seq must be drawn in order");

    let writers: Vec<_> = (0..8)
        .map(|w: u8| {
            let db = db.clone();
            tokio::spawn(async move {
                for i in 0..40 {
                    if (w + i) % 2 == 0 {
                        assert!(append(&db, id, &[w, i]).await.unwrap());
                    } else {
                        let mut tx = db.begin().await.unwrap();
                        assert!(append(&mut *tx, id, &[w, i]).await.unwrap());
                        sqlx::query("SELECT pg_sleep($1)")
                            .bind(f64::from((w * 7 + i) % 4) / 1000.0)
                            .execute(&mut *tx)
                            .await
                            .unwrap();
                        tx.commit().await.unwrap();
                    }
                }
            })
        })
        .collect();
    let (mut seen, mut cursor) = (Vec::new(), 0);
    while !writers.iter().all(|w| w.is_finished()) {
        catch_up(&db, user, &mut seen, &mut cursor).await;
    }
    for w in writers {
        w.await.unwrap();
    }
    catch_up(&db, user, &mut seen, &mut cursor).await;
    let all: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT ciphertext FROM items WHERE user_id = $1 ORDER BY seq")
            .bind(user)
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(all.len(), 320);
    assert_eq!(seen, all, "every row once, in order");
}

#[tokio::test]
async fn auth_boundaries() {
    let h = Harness::new().await;
    assert_eq!(
        h.call("GET", "/api/v1/items", None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call("GET", "/api/v1/items", Some("eider_session=forged"), None)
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
    let prompt = json!(PROMPT.as_millis() as u64);
    assert_eq!(body["options"]["publicKey"]["timeout"], prompt);
    assert!(body["ceremony"].is_string());

    let (s, body) = h
        .call("POST", "/api/v1/login/start", None, Some(json!({})))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert!(body["options"]["publicKey"]["challenge"].is_string());
    assert_eq!(body["options"]["publicKey"]["timeout"], prompt);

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
    async fn set_active(Query(q): Query<Value>) -> Result<Json<Value>, StatusCode> {
        (q["address"] == "quiet-river-duck")
            .then(|| Json(json!({"active": q["active"] == "true"})))
            .ok_or(StatusCode::NOT_FOUND)
    }
    let router = Router::new()
        .route("/api/auth/loginlink", get(|| async { Json(json!({})) }))
        .route("/api/auth/login", get(login))
        .route("/api/email/dashboard", get(dashboard))
        .route("/api/email/addresses", post(generate).put(set_active));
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
    let (_, cookie) = h.member().await;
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
            Some(json!({"username": "joe_fang"})),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT, "usernames may hold underscores");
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

    for active in [false, true] {
        let (sealed, _) = h.seal(
            "/api/v1/ddg/status",
            json!({"ts": now_ms(), "token": "access", "active": active}),
        );
        let body = json!({"address": "quiet-river-duck@duck.com", "sealed": sealed});
        assert_eq!(
            h.call("POST", "/api/v1/ddg/status", c, Some(body)).await.1,
            json!({ "active": active })
        );
    }
    let (sealed, _) = h.seal(
        "/api/v1/ddg/status",
        json!({"ts": now_ms(), "token": "access", "active": false}),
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
    let (_, cookie) = h.member().await;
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
        "INSERT INTO credentials (id, user_id, passkey, wrapped_dek, label) VALUES ($1, $2, $3::jsonb, '\\x00', 'test')",
    )
    .bind(id)
    .bind(user)
    .bind(include_str!("../src/db/fixtures/passkey-es256.json"))
    .execute(&h.app.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn last_passkey_cannot_be_revoked() {
    use eider::db::credentials::{Revoked, revoke};
    let h = Harness::new().await;
    let (user, _) = h.user();
    let (other, _) = h.user();
    let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
    add_credential(&h, user, &a).await;
    add_credential(&h, user, &b).await;

    assert!(matches!(
        revoke(&h.app.db, UserId::for_tests(other), &a)
            .await
            .unwrap(),
        Revoked::NotFound
    ));
    assert!(matches!(
        revoke(&h.app.db, UserId::for_tests(user), &a)
            .await
            .unwrap(),
        Revoked::Done
    ));
    assert!(matches!(
        revoke(&h.app.db, UserId::for_tests(user), &a)
            .await
            .unwrap(),
        Revoked::NotFound
    ));
    assert!(matches!(
        revoke(&h.app.db, UserId::for_tests(user), &b)
            .await
            .unwrap(),
        Revoked::LastActive
    ));
}

#[tokio::test]
async fn concurrent_revokes_keep_one_passkey() {
    use eider::db::credentials::{Revoked, revoke};
    let h = Harness::new().await;
    for _ in 0..50 {
        let (user, _) = h.user();
        let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
        add_credential(&h, user, &a).await;
        add_credential(&h, user, &b).await;
        let (ra, rb) = tokio::join!(
            revoke(&h.app.db, UserId::for_tests(user), &a),
            revoke(&h.app.db, UserId::for_tests(user), &b)
        );
        let done = [ra.unwrap(), rb.unwrap()]
            .iter()
            .filter(|r| matches!(r, Revoked::Done))
            .count();
        assert_eq!(done, 1);
    }
}

#[tokio::test]
async fn passkey_changes_need_fresh_session() {
    let h = Harness::new().await;
    let (user, fresh) = h.user();
    let (_, other) = h.member().await;
    let stale = h.stale_cookie(user);
    let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
    add_credential(&h, user, &a).await;
    add_credential(&h, user, &b).await;
    let register = "/api/v1/register/start";
    let (s, body) = h
        .call("POST", register, Some(&stale), Some(json!({})))
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"], json!("reauth"));
    let (s, body) = h
        .call("POST", register, Some(&fresh), Some(json!({})))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        body["options"]["publicKey"]["user"]["id"],
        json!(URL_SAFE_NO_PAD.encode(user.as_bytes()))
    );
    let (s, _) = h.call("GET", "/api/v1/items", Some(&stale), None).await;
    assert_eq!(s, StatusCode::OK, "stale sessions keep ordinary access");

    let revoke = |id: &[u8]| format!("/api/v1/credentials/{}/revoke", URL_SAFE_NO_PAD.encode(id));
    let (s, body) = h.call("POST", &revoke(&a), Some(&stale), None).await;
    assert_eq!(
        (s, &body["error"]),
        (StatusCode::UNAUTHORIZED, &json!("reauth"))
    );
    assert_eq!(
        h.call("POST", &revoke(&a), Some(&other), None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        h.call("POST", &revoke(&a), Some(&fresh), None).await.0,
        StatusCode::NO_CONTENT
    );
    let (s, body) = h.call("POST", &revoke(&b), Some(&fresh), None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], json!("last_passkey"));
}

#[tokio::test]
async fn failed_elevation_keeps_the_session() {
    let h = Harness::new().await;
    let (user, _) = h.member().await;
    let stale = h.stale_cookie(user);
    let (_, login) = h
        .call("POST", "/api/v1/login/start", None, Some(json!({})))
        .await;
    // Not verified yet: user handle names someone else.
    let other_account = json!({
        "id": "AA", "rawId": "AA", "type": "public-key", "extensions": {},
        "response": {
            "authenticatorData": "AA", "clientDataJSON": "AA", "signature": "AA",
            "userHandle": URL_SAFE_NO_PAD.encode(Uuid::new_v4().as_bytes()),
        },
    });
    let attempts = [
        ("/api/v1/register/start", json!({}), "reauth"),
        ("/api/v1/credentials/AAAA/revoke", json!({}), "reauth"),
        (
            "/api/v1/login/finish",
            json!({"ceremony": login["ceremony"], "credential": other_account, "user_id": user}),
            "wrong_account",
        ),
    ];
    for (uri, body, error) in attempts {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::ORIGIN, ORIGIN)
            .header(header::COOKIE, &stale)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = h.router.clone().oneshot(req).await.unwrap();
        assert!(res.headers().get(header::SET_COOKIE).is_none(), "{uri}");
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["error"], json!(error), "{uri}");
    }
    let (s, _) = h.call("GET", "/api/v1/items", Some(&stale), None).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn strangers_may_send_little_and_users_more() {
    let h = Harness::new().await;
    let (_, cookie) = h.user();
    let body = |bytes: usize| Some(json!({ "ciphertext": "A".repeat(bytes) }));
    for path in ["/register/start", "/register/finish", "/login/finish"] {
        let uri = format!("/api/v1{path}");
        for cookie in [None, Some(&*cookie)] {
            let (s, body) = h.call("POST", &uri, cookie, body(64 << 10)).await;
            assert_eq!(
                (s, &body["error"]),
                (StatusCode::PAYLOAD_TOO_LARGE, &json!("too_large"))
            );
        }
    }
    let save = |cookie, bytes| h.call("POST", "/api/v1/items", cookie, body(bytes));
    assert_eq!(save(None, 3 << 20).await.0, StatusCode::UNAUTHORIZED);
    let status = save(Some(&*cookie), 64 << 10).await.0;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let status = save(Some(&*cookie), 3 << 20).await.0;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn passkeys_rename_with_an_ordinary_session() {
    let h = Harness::new().await;
    let (user, _) = h.user();
    let (_, other) = h.member().await;
    let stale = h.stale_cookie(user);
    let (a, b) = (Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes());
    add_credential(&h, user, &a).await;
    add_credential(&h, user, &b).await;
    let rename = |id: &[u8]| format!("/api/v1/credentials/{}/rename", URL_SAFE_NO_PAD.encode(id));
    let label = |l: &str| Some(json!({ "label": l }));

    let (s, _) = h
        .call("POST", &rename(&a), Some(&stale), label("  Laptop  "))
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (_, list) = h
        .call("GET", "/api/v1/credentials", Some(&stale), None)
        .await;
    let labels: Vec<&Value> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|c| &c["label"])
        .collect();
    assert!(
        labels.contains(&&json!("Laptop")),
        "label is trimmed and saved: {labels:?}"
    );

    // longest that page allows, in script that takes most bytes
    let (s, _) = h
        .call(
            "POST",
            &rename(&a),
            Some(&stale),
            label(&"\u{5b57}".repeat(64)),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);

    for bad in ["", "   ", &"x".repeat(257), "a\0b"] {
        let (s, body) = h.call("POST", &rename(&a), Some(&stale), label(bad)).await;
        assert_eq!(
            (s, &body["error"]),
            (StatusCode::BAD_REQUEST, &json!("label"))
        );
    }
    assert_eq!(
        h.call("POST", &rename(&a), None, label("x")).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.call("POST", &rename(&a), Some(&other), label("x"))
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    eider::db::credentials::revoke(&h.app.db, UserId::for_tests(user), &b)
        .await
        .unwrap();
    assert_eq!(
        h.call("POST", &rename(&b), Some(&stale), label("x"))
            .await
            .0,
        StatusCode::NOT_FOUND,
        "a revoked passkey keeps its label"
    );
}

#[tokio::test]
async fn deleting_a_user_removes_its_rows_and_sessions() {
    let _tables = TABLES.lock().await;
    use eider::db::users::{list, purge};
    let h = Harness::new().await;
    let (gone, cookie) = h.member().await;
    let (kept, other) = h.member().await;
    for c in [&cookie, &other] {
        let item = Some(json!({"ciphertext": "AAAA"}));
        let (s, _) = h.call("POST", "/api/v1/items", Some(c), item).await;
        assert_eq!(s, StatusCode::NO_CONTENT);
    }
    // Deletes only for named user, updates never.
    for (sql, user) in [
        ("DELETE FROM items WHERE user_id = $1", kept),
        ("DELETE FROM credentials WHERE user_id = $1", kept),
        (
            "UPDATE items SET ciphertext = '\\x00' WHERE user_id = $1",
            gone,
        ),
    ] {
        let mut tx = h.app.db.begin().await.unwrap();
        sqlx::query("SELECT set_config('eider.purge', $1, true)")
            .bind(gone.to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        let err = sqlx::query(sql).bind(user).execute(&mut *tx).await;
        assert!(err.is_err(), "{sql} must fail");
    }

    let users = list(&h.app.db).await.unwrap();
    let row = users.iter().find(|u| u.id == gone).unwrap();
    assert_eq!((row.items, row.names.clone()), (1, vec!["test".to_owned()]));

    let done = purge(&h.app.db, gone).await.unwrap();
    assert_eq!((done.passkeys, done.items), (1, 1));
    let users = list(&h.app.db).await.unwrap();
    assert!(users.iter().all(|u| u.id != gone));
    assert!(users.iter().any(|u| u.id == kept));

    for (method, uri, body) in [
        ("GET", "/api/v1/items", None),
        ("POST", "/api/v1/items", Some(json!({"ciphertext": "AAAA"}))),
        ("POST", "/api/v1/register/start", Some(json!({}))),
    ] {
        let (s, _) = h.call(method, uri, Some(&cookie), body).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{method} {uri}");
    }
    let (s, page) = h.call("GET", "/api/v1/items", Some(&other), None).await;
    assert_eq!(
        (s, page["items"].as_array().unwrap().len()),
        (StatusCode::OK, 1)
    );

    // Registration that began before delete adds nothing. New user may join.
    use eider::auth::Enroll;
    use eider::db::credentials::{NewCredential, insert};
    let mut passkey: Value =
        serde_json::from_str(include_str!("../src/db/fixtures/passkey-es256.json")).unwrap();
    // Id of its own: row stays, and tests may run again on same database.
    passkey["cred"]["cred_id"] = URL_SAFE_NO_PAD.encode(Uuid::new_v4()).into();
    let passkey = serde_json::from_value(passkey).unwrap();
    let add = |user, enroll| NewCredential {
        user: UserId::for_tests(user),
        passkey: &passkey,
        wrapped_dek: b"\x00",
        label: "late",
        enroll,
    };
    assert!(
        !insert(&h.app.db, add(gone, Enroll::AddPasskey))
            .await
            .unwrap()
    );
    assert!(
        insert(&h.app.db, add(Uuid::new_v4(), Enroll::NewUser))
            .await
            .unwrap()
    );
}

impl Harness {
    async fn post(&self, uri: &str, cookie: Option<&str>, body: &Value) -> StatusCode {
        self.call("POST", uri, cookie, Some(body.clone())).await.0
    }

    // Ceremony token and options of a new prompt.
    async fn prompt(&self, uri: &str, cookie: Option<&str>, body: Value) -> (Value, Value) {
        let (s, v) = self.call("POST", uri, cookie, Some(body)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        (v["ceremony"].clone(), v["options"].clone())
    }

    // Finish request for new vault.
    async fn join(&self, passkey: &Authenticator) -> (Value, Value) {
        let invite = self.app.keys.invite.issue(&Invite, FRESH_TTL);
        let body = json!({"invite": invite});
        let (ceremony, options) = self.prompt("/api/v1/register/start", None, body).await;
        (registered(&ceremony, passkey.create(&options)), options)
    }

    async fn sign_in(&self, passkey: &Authenticator, user: Uuid) -> Value {
        let (ceremony, options) = self.prompt("/api/v1/login/start", None, json!({})).await;
        json!({"ceremony": ceremony, "credential": passkey.get(&options, user)})
    }
}

fn registered(ceremony: &Value, credential: Value) -> Value {
    json!({"ceremony": ceremony, "credential": credential, "label": "test", "wrapped_dek": "AAAA"})
}

const REGISTER: &str = "/api/v1/register/finish";
const LOGIN: &str = "/api/v1/login/finish";

#[tokio::test]
async fn an_answer_signs_in_once() {
    let h = Harness::new().await;
    let passkey = Authenticator::new();
    let (join, _) = h.join(&passkey).await;
    let (s, v) = h.call("POST", REGISTER, None, Some(join)).await;
    assert_eq!(s, StatusCode::OK);
    let user = v["user_id"].as_str().unwrap().parse().unwrap();

    let older = h.sign_in(&passkey, user).await;
    tokio::time::sleep(Duration::from_millis(2)).await;
    let mut answer = h.sign_in(&passkey, user).await;

    // Refused answer uses nothing up.
    let signature = answer["credential"]["response"]["signature"].take();
    answer["credential"]["response"]["signature"] =
        older["credential"]["response"]["signature"].clone();
    assert_eq!(h.post(LOGIN, None, &answer).await, StatusCode::UNAUTHORIZED);
    answer["credential"]["response"]["signature"] = signature;

    let post = || h.post(LOGIN, None, &answer);
    let (a, b, c, d) = tokio::join!(post(), post(), post(), post());
    let accepted = [a, b, c, d].iter().filter(|s| s.is_success()).count();
    assert_eq!(accepted, 1);
    for late in [&answer, &older] {
        let (s, v) = h.call("POST", LOGIN, None, Some(late.clone())).await;
        assert_eq!(
            (s, &v["error"]),
            (StatusCode::BAD_REQUEST, &json!("ceremony"))
        );
    }

    tokio::time::sleep(Duration::from_millis(2)).await;
    let next = h.sign_in(&passkey, user).await;
    assert_eq!(h.post(LOGIN, None, &next).await, StatusCode::OK);
}

// Given in verify/proverif/auth.pv.
#[tokio::test]
async fn an_answer_needs_this_site_and_a_verified_user() {
    let h = Harness::new().await;
    let passkey = Authenticator::new();
    let (join, _) = h.join(&passkey).await;
    let (_, v) = h.call("POST", REGISTER, None, Some(join)).await;
    let user = v["user_id"].as_str().unwrap().parse().unwrap();
    let start = "/api/v1/login/start";

    for (domain, origin, flags) in [
        ("evil.example", ORIGIN, VERIFIED),
        (DOMAIN, "http://evil.example", VERIFIED),
        (DOMAIN, "http://sub.localhost:8080", VERIFIED),
        (DOMAIN, "http://localhost:8081", VERIFIED),
        (DOMAIN, ORIGIN, PRESENT),
    ] {
        let (ceremony, options) = h.prompt(start, None, json!({})).await;
        let credential = passkey.get_at(&options, user, domain, origin, flags);
        let body = json!({"ceremony": ceremony, "credential": credential});
        let s = h.post(LOGIN, None, &body).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{domain} {origin} {flags:b}");
    }

    let (ceremony, _) = h.prompt(start, None, json!({})).await;
    let (_, other) = h.prompt(start, None, json!({})).await;
    let body = json!({"ceremony": ceremony, "credential": passkey.get(&other, user)});
    assert_eq!(h.post(LOGIN, None, &body).await, StatusCode::UNAUTHORIZED);

    let answer = h.sign_in(&passkey, user).await;
    assert_eq!(h.post(LOGIN, None, &answer).await, StatusCode::OK);
}

// As if proxy had logged request: attacker has ceremony token, not cookie.
#[tokio::test]
async fn a_logged_registration_adds_no_other_passkey() {
    let h = Harness::new().await;
    let (join, options) = h.join(&Authenticator::new()).await;
    let (s, v) = h.call("POST", REGISTER, None, Some(join.clone())).await;
    assert_eq!(s, StatusCode::OK);
    let user = v["user_id"].as_str().unwrap().parse().unwrap();
    let theirs = registered(&join["ceremony"], Authenticator::new().create(&options));
    for body in [&join, &theirs] {
        assert_eq!(h.post(REGISTER, None, body).await, StatusCode::UNAUTHORIZED);
    }

    let cookie = h.cookie(user, now_ms());
    let start = "/api/v1/register/start";
    let (ceremony, options) = h.prompt(start, Some(&cookie), json!({})).await;
    let mine = registered(&ceremony, Authenticator::new().create(&options));
    let theirs = registered(&ceremony, Authenticator::new().create(&options));
    let (_, stranger) = h.member().await;
    for cookie in [None, Some(stranger.as_str())] {
        let s = h.post(REGISTER, cookie, &theirs).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(h.post(REGISTER, Some(&cookie), &mine).await, StatusCode::OK);

    let (_, listed) = h
        .call("GET", "/api/v1/credentials", Some(&cookie), None)
        .await;
    assert_eq!(listed.as_array().unwrap().len(), 2);
}
