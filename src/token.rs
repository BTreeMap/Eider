use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;

const TAG_LEN: usize = 16;

#[derive(Clone)]
pub struct MacKey([u8; blake3::KEY_LEN]);

#[derive(Serialize, Deserialize)]
struct Expiring<T> {
    exp: u64,
    #[serde(rename = "v")]
    claims: T,
}

impl MacKey {
    pub fn derive(context: &str, secret: &[u8]) -> Self {
        Self(blake3::derive_key(context, secret))
    }

    pub fn sign<T: Serialize>(&self, claims: &T) -> String {
        let mut bytes = serde_json::to_vec(claims).expect("claims serialize");
        let tag = self.tag(&bytes);
        bytes.extend_from_slice(&tag);
        URL_SAFE_NO_PAD.encode(bytes)
    }

    pub fn verify<T: DeserializeOwned>(&self, token: &str) -> Option<T> {
        let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
        let (body, tag) = split_tag(&bytes)?;
        if !bool::from(self.tag(body).ct_eq(tag)) {
            return None;
        }
        serde_json::from_slice(body).ok()
    }

    pub fn issue<T: Serialize>(&self, claims: &T, ttl: Duration) -> String {
        let ttl = u64::try_from(ttl.as_millis()).unwrap_or(u64::MAX);
        self.sign(&Expiring {
            exp: expiry(now_ms(), ttl),
            claims,
        })
    }

    pub fn accept<T: DeserializeOwned>(&self, token: &str) -> Option<T> {
        let Expiring { exp, claims } = self.verify(token)?;
        live(exp, now_ms()).then_some(claims)
    }

    fn tag(&self, body: &[u8]) -> [u8; TAG_LEN] {
        let hash = blake3::keyed_hash(&self.0, body);
        let mut tag = [0; TAG_LEN];
        tag.copy_from_slice(&hash.as_bytes()[..TAG_LEN]);
        tag
    }
}

// body ‖ tag, with the tag the last TAG_LEN bytes; shorter input has no tag.
fn split_tag(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let split = bytes.len().checked_sub(TAG_LEN)?;
    Some(bytes.split_at(split))
}

const fn expiry(now: u64, ttl: u64) -> u64 {
    now.saturating_add(ttl)
}

const fn live(exp: u64, now: u64) -> bool {
    now <= exp
}

pub fn now_ms() -> u64 {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock after epoch");
    u64::try_from(since.as_millis()).expect("ms fits u64")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(ctx: &str) -> MacKey {
        MacKey::derive(ctx, b"0123456789abcdef0123456789abcdef")
    }

    #[test]
    fn round_trip() {
        let k = key("a");
        assert_eq!(k.verify::<u32>(&k.sign(&7u32)), Some(7));
    }

    #[test]
    fn rejects_other_key() {
        assert_eq!(key("b").verify::<u32>(&key("a").sign(&7u32)), None);
    }

    #[test]
    fn rejects_tamper() {
        let k = key("a");
        let mut bytes = URL_SAFE_NO_PAD.decode(k.sign(&7u32)).unwrap();
        bytes[0] ^= 1;
        assert_eq!(k.verify::<u32>(&URL_SAFE_NO_PAD.encode(bytes)), None);
    }

    #[test]
    fn rejects_garbage() {
        let k = key("a");
        for t in ["", "!!", "AAAA"] {
            assert_eq!(k.verify::<u32>(t), None);
        }
    }

    #[test]
    fn expiry() {
        let k = key("a");
        assert_eq!(
            k.accept::<u32>(&k.issue(&7u32, Duration::from_secs(5))),
            Some(7)
        );
        let stale = k.sign(&Expiring {
            exp: now_ms() - 1,
            claims: 7u32,
        });
        assert_eq!(k.accept::<u32>(&stale), None);
    }
}

#[cfg(kani)]
mod proofs {
    use super::*;

    // Splitting never panics, keeps every byte, and yields a full tag exactly when one fits.
    #[kani::proof]
    #[kani::unwind(40)]
    fn split_tag_partitions() {
        let bytes: [u8; 32] = kani::any();
        let len: usize = kani::any();
        kani::assume(len <= 32);
        let input = &bytes[..len];
        kani::cover!(len == TAG_LEN, "an empty body with a tag");
        match split_tag(input) {
            None => assert!(len < TAG_LEN),
            Some((body, tag)) => {
                assert_eq!(tag.len(), TAG_LEN);
                assert_eq!(body.len() + tag.len(), len);
                assert!(body.iter().chain(tag).eq(input.iter()));
            }
        }
    }

    // A token issued at time t with lifetime ttl is accepted exactly during [t, t + ttl],
    // with no overflow near u64::MAX.
    #[kani::proof]
    fn tokens_live_for_their_ttl() {
        let (issued, ttl, now): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        kani::assume(issued <= now);
        let spec = (now as u128) <= (issued as u128) + (ttl as u128);
        assert_eq!(live(expiry(issued, ttl), now), spec);
    }
}
