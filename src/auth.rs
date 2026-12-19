use std::time::Duration;

use anyhow::Result;
use axum::http::HeaderMap;
use axum::http::header::COOKIE;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use webauthn_rs::prelude::{
    DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Url,
};
use webauthn_rs::{Webauthn, WebauthnBuilder};

use crate::db::credentials::Active;
use crate::token::{MacKey, now_ms};

// One passkey prompt, login or registration: the browser's timeout and the ceremony token's lifetime.
pub const CEREMONY_TTL: Duration = Duration::from_secs(30);
pub const SESSION_TTL: Duration = Duration::from_secs(30 * 24 * 3600);
const FRESH_MS: u64 = 120_000;
pub const FRESH_TTL: Duration = Duration::from_millis(FRESH_MS);
const SESSION_COOKIE: &str = "eider_session";

// Constructed only in this module: from a MAC-verified session or ceremony, an
// invite, or a verified assertion. Vault queries take a UserId, so no handler can
// reach another user's rows with an id taken from a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UserId(Uuid);

impl UserId {
    pub fn uuid(self) -> Uuid {
        self.0
    }

    #[cfg(feature = "integration")]
    pub fn for_tests(id: Uuid) -> Self {
        Self(id)
    }
}

// Proof that a WebAuthn ceremony for this user verified just now. Constructed only
// by verify_login and verify_registration; issuing a session consumes one.
pub struct Asserted(UserId);

impl Asserted {
    pub fn user(&self) -> UserId {
        self.0
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Ceremony {
    Login {
        state: DiscoverableAuthentication,
    },
    Register {
        user: Uuid,
        state: PasskeyRegistration,
        enroll: Enroll,
    },
}

// What a registration enrolls. Adding a passkey needs the user to still exist when it finishes, so a
// registration under way cannot bring back a user deleted meanwhile.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Enroll {
    NewUser,
    AddPasskey,
}

#[derive(Serialize, Deserialize)]
pub struct Invite;

#[derive(Serialize, Deserialize)]
struct SessionClaims {
    user: Uuid,
    iat: u64,
}

pub struct Session {
    pub user: UserId,
    iat: u64,
}

impl Session {
    pub fn is_fresh(&self, now: u64) -> bool {
        fresh_at(self.iat, now)
    }
}

// Sudo mode: passkey changes need a session issued at most FRESH_MS ago. A session
// stamped in the future (server clock stepped back) is not fresh.
pub const fn fresh_at(iat: u64, now: u64) -> bool {
    iat <= now && now - iat <= FRESH_MS
}

pub fn webauthn(rp_id: &str, origin: &Url) -> Result<Webauthn> {
    Ok(WebauthnBuilder::new(rp_id, origin)?
        .rp_name("Eider")
        .timeout(CEREMONY_TTL)
        .build()?)
}

pub fn new_user(invites: &MacKey, invite: &str) -> Option<UserId> {
    invites
        .accept::<Invite>(invite)
        .map(|Invite| UserId(Uuid::new_v4()))
}

pub fn start_login(ceremonies: &MacKey, state: DiscoverableAuthentication) -> String {
    ceremonies.issue(&Ceremony::Login { state }, CEREMONY_TTL)
}

pub fn start_registration(
    ceremonies: &MacKey,
    user: UserId,
    state: PasskeyRegistration,
    enroll: Enroll,
) -> String {
    let user = user.0;
    ceremonies.issue(
        &Ceremony::Register {
            user,
            state,
            enroll,
        },
        CEREMONY_TTL,
    )
}

pub fn login_state(ceremonies: &MacKey, token: &str) -> Option<DiscoverableAuthentication> {
    match ceremonies.accept(token)? {
        Ceremony::Login { state } => Some(state),
        Ceremony::Register { .. } => None,
    }
}

pub fn registration_state(
    ceremonies: &MacKey,
    token: &str,
) -> Option<(UserId, PasskeyRegistration, Enroll)> {
    match ceremonies.accept(token)? {
        Ceremony::Register {
            user,
            state,
            enroll,
        } => Some((UserId(user), state, enroll)),
        Ceremony::Login { .. } => None,
    }
}

// The credential row names its owner, so a verified assertion proves that user.
pub fn verify_login(
    webauthn: &Webauthn,
    state: DiscoverableAuthentication,
    credential: &PublicKeyCredential,
    active: &Active,
) -> Option<Asserted> {
    webauthn
        .finish_discoverable_authentication_v2(credential, state, active.passkey())
        .ok()
        .map(|_| Asserted(UserId(active.user_id())))
}

pub fn verify_registration(
    webauthn: &Webauthn,
    user: UserId,
    state: &PasskeyRegistration,
    credential: &RegisterPublicKeyCredential,
) -> Option<(Asserted, Passkey)> {
    let passkey = webauthn
        .finish_passkey_registration(credential, state)
        .ok()?;
    Some((Asserted(user), passkey))
}

pub fn issue_session(sessions: &MacKey, asserted: &Asserted) -> String {
    let claims = SessionClaims {
        user: asserted.0.0,
        iat: now_ms(),
    };
    sessions.issue(&claims, SESSION_TTL)
}

#[cfg(feature = "integration")]
pub fn session_for_tests(sessions: &MacKey, user: Uuid, iat: u64) -> String {
    sessions.issue(&SessionClaims { user, iat }, SESSION_TTL)
}

pub fn session(headers: &HeaderMap, sessions: &MacKey) -> Option<Session> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().strip_prefix(SESSION_COOKIE)?.strip_prefix('='))
        .find_map(|token| sessions.accept::<SessionClaims>(token))
        .map(|c| Session {
            user: UserId(c.user),
            iat: c.iat,
        })
}

pub fn session_cookie(token: Option<&str>, secure: bool) -> String {
    let (value, max_age) = match token {
        Some(t) => (t, SESSION_TTL.as_secs()),
        None => ("", 0),
    };
    let secure = if secure { "; Secure" } else { "" };
    format!(
        "{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn key() -> MacKey {
        MacKey::derive("t", b"0123456789abcdef0123456789abcdef")
    }

    fn headers(cookie: &str) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(COOKIE, HeaderValue::from_str(cookie).unwrap());
        h
    }

    #[test]
    fn reads_session_among_cookies() {
        let user = Uuid::new_v4();
        let token = issue_session(&key(), &Asserted(UserId(user)));
        let found = session(
            &headers(&format!("a=b; {SESSION_COOKIE}={token}; c=d")),
            &key(),
        );
        let found = found.unwrap();
        assert_eq!(found.user.uuid(), user);
        assert!(found.is_fresh(now_ms()));
    }

    #[test]
    fn ignores_lookalike_and_forged_cookies() {
        let token = issue_session(&key(), &Asserted(UserId(Uuid::new_v4())));
        let lookalike = format!("{SESSION_COOKIE}_x={token}");
        assert!(session(&headers(&lookalike), &key()).is_none());
        let other = MacKey::derive("u", b"0123456789abcdef0123456789abcdef");
        let forged = other.issue(
            &SessionClaims {
                user: Uuid::new_v4(),
                iat: now_ms(),
            },
            SESSION_TTL,
        );
        let forged = format!("{SESSION_COOKIE}={forged}");
        assert!(session(&headers(&forged), &key()).is_none());
    }

    #[test]
    fn ceremonies_do_not_cross() {
        let user = UserId(Uuid::new_v4());
        let w = webauthn("localhost", &"http://localhost:8080".parse().unwrap()).unwrap();
        let (_, reg) = w
            .start_passkey_registration(user.0, "u", "u", None)
            .unwrap();
        let (_, login) = w.start_discoverable_authentication().unwrap();
        let reg = start_registration(&key(), user, reg, Enroll::AddPasskey);
        let login = start_login(&key(), login);
        assert!(login_state(&key(), &reg).is_none());
        assert!(registration_state(&key(), &login).is_none());
        let (who, _, enroll) = registration_state(&key(), &reg).unwrap();
        assert_eq!((who, enroll), (user, Enroll::AddPasskey));
    }
}

#[cfg(kani)]
mod proofs {
    use super::*;

    // Freshness means exactly iat <= now <= iat + FRESH_MS, for every pair of
    // u64 timestamps, with no overflow.
    #[kani::proof]
    fn fresh_at_is_the_window() {
        let (iat, now): (u64, u64) = (kani::any(), kani::any());
        let spec =
            (iat as u128) <= (now as u128) && (now as u128) <= (iat as u128) + FRESH_MS as u128;
        assert_eq!(fresh_at(iat, now), spec);
    }

    // Freshness only ends: once stale, a session stays stale as time moves on.
    #[kani::proof]
    fn staleness_is_permanent() {
        let (iat, now, later): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        kani::assume(iat <= now && now <= later);
        if !fresh_at(iat, now) {
            kani::cover!(now > iat, "a stale session");
            assert!(!fresh_at(iat, later));
        }
    }

    // A session is fresh at the moment it is issued.
    #[kani::proof]
    fn fresh_when_issued() {
        let now: u64 = kani::any();
        assert!(fresh_at(now, now));
    }
}
