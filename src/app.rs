use std::sync::Mutex;
use std::time::{Duration, Instant};

use sqlx::PgPool;
use webauthn_rs::Webauthn;

use crate::ddg::Ddg;
use crate::keys::Keys;

pub struct App {
    pub db: PgPool,
    pub keys: Keys,
    pub webauthn: Webauthn,
    pub ddg: Ddg,
    pub relay_limit: RelayLimit,
    pub origin: String,
    pub secure_cookie: bool,
}

const BURST: u32 = 30;
// One more after each.
const PAUSE: Duration = Duration::from_secs(2);

// Calls to DuckDuckGo, over all users. Holds when burst is whole again.
#[derive(Default)]
pub struct RelayLimit(Mutex<Option<Instant>>);

impl RelayLimit {
    pub fn admits(&self, now: Instant) -> bool {
        let mut whole = self.0.lock().unwrap();
        let next = whole.map_or(now, |at| at.max(now)) + PAUSE;
        let fits = next - now <= PAUSE * BURST;
        if fits {
            *whole = Some(next);
        }
        fits
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_burst_and_then_one_each_two_seconds() {
        let limit = RelayLimit::default();
        let now = Instant::now();
        let admitted = |at| (0..100).filter(|_| limit.admits(at)).count();
        assert_eq!(admitted(now), 30);
        assert_eq!(admitted(now + PAUSE - Duration::from_millis(1)), 0);
        assert_eq!(admitted(now + PAUSE), 1);
        assert_eq!(admitted(now + PAUSE * 4), 3);
        assert_eq!(admitted(now + PAUSE * 1000), 30);
    }
}
