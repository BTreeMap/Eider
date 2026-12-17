use crate::seal::SealKey;
use crate::token::MacKey;

pub struct Keys {
    pub session: MacKey,
    pub ceremony: MacKey,
    pub step_up: MacKey,
    pub invite: MacKey,
    pub cursor: MacKey,
    pub seal: SealKey,
}

impl Keys {
    pub fn derive(secret: &[u8]) -> Self {
        Self {
            session: MacKey::derive("eider 2026-12-16 session mac v1", secret),
            ceremony: MacKey::derive("eider 2026-12-16 ceremony mac v1", secret),
            step_up: MacKey::derive("eider 2026-12-16 step-up mac v1", secret),
            invite: MacKey::derive("eider 2026-12-16 invite mac v1", secret),
            cursor: MacKey::derive("eider 2026-12-16 cursor mac v1", secret),
            seal: SealKey::derive(&blake3::derive_key(
                "eider 2026-12-16 seal x25519 v1",
                secret,
            )),
        }
    }
}
