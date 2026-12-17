use std::num::NonZeroU32;

use governor::{DefaultDirectRateLimiter, Quota, RateLimiter};
use sqlx::PgPool;
use webauthn_rs::Webauthn;

use crate::ddg::Ddg;
use crate::keys::Keys;

pub struct App {
    pub db: PgPool,
    pub keys: Keys,
    pub webauthn: Webauthn,
    pub ddg: Ddg,
    pub relay_limit: DefaultDirectRateLimiter,
    pub origin: String,
    pub secure_cookie: bool,
}

pub fn relay_limiter() -> DefaultDirectRateLimiter {
    let per_minute = NonZeroU32::new(30).expect("nonzero");
    RateLimiter::direct(Quota::per_minute(per_minute))
}
