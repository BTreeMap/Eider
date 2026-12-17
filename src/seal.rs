use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable, Kem, OpModeR, Serializable};

type Dhkem = X25519HkdfSha256;

const INFO: &[u8] = b"eider relay v1";
const REPLY_EXPORT: &[u8] = b"eider reply v1";
const NONCE_LEN: usize = 12;

pub struct SealKey {
    secret: <Dhkem as Kem>::PrivateKey,
    pub public: Vec<u8>,
    pub kid: String,
}

pub struct Opened {
    pub plaintext: Vec<u8>,
    pub reply: ReplyKey,
}

pub struct ReplyKey([u8; 32]);

#[derive(Debug, PartialEq, Eq)]
pub enum SealError {
    UnknownKid,
    Malformed,
}

impl SealKey {
    pub fn derive(ikm: &[u8; 32]) -> Self {
        let (secret, public) = Dhkem::derive_keypair(ikm);
        let public = public.to_bytes().to_vec();
        let kid = URL_SAFE_NO_PAD.encode(&blake3::hash(&public).as_bytes()[..8]);
        Self {
            secret,
            public,
            kid,
        }
    }

    // Envelope: "<kid>.<b64url(enc ‖ ct)>"; aad binds the request path.
    pub fn open(&self, envelope: &str, path: &str) -> Result<Opened, SealError> {
        let (kid, body) = envelope.split_once('.').ok_or(SealError::Malformed)?;
        if kid != self.kid {
            return Err(SealError::UnknownKid);
        }
        let bytes = URL_SAFE_NO_PAD
            .decode(body)
            .map_err(|_| SealError::Malformed)?;
        let enc_len = <Dhkem as Kem>::EncappedKey::size();
        if bytes.len() < enc_len {
            return Err(SealError::Malformed);
        }
        let (enc, ct) = bytes.split_at(enc_len);
        let enc = <Dhkem as Kem>::EncappedKey::from_bytes(enc).map_err(|_| SealError::Malformed)?;
        let mut ctx = hpke::setup_receiver::<AesGcm256, HkdfSha256, Dhkem>(
            &OpModeR::Base,
            &self.secret,
            &enc,
            INFO,
        )
        .map_err(|_| SealError::Malformed)?;
        let plaintext = ctx
            .open(ct, &aad(&self.kid, path))
            .map_err(|_| SealError::Malformed)?;
        let mut reply = [0; 32];
        ctx.export(REPLY_EXPORT, &mut reply)
            .expect("32 bytes is a valid export length");
        Ok(Opened {
            plaintext,
            reply: ReplyKey(reply),
        })
    }
}

impl ReplyKey {
    // b64url(nonce ‖ AES-256-GCM(plaintext)).
    pub fn seal(&self, plaintext: &[u8]) -> String {
        let mut nonce = [0; NONCE_LEN];
        getrandom::fill(&mut nonce).expect("os rng");
        let ct = Aes256Gcm::new(&self.0.into())
            .encrypt(&Nonce::from(nonce), plaintext)
            .expect("aes-gcm encrypt");
        let mut out = nonce.to_vec();
        out.extend_from_slice(&ct);
        URL_SAFE_NO_PAD.encode(out)
    }
}

fn aad(kid: &str, path: &str) -> Vec<u8> {
    [kid.as_bytes(), b"\0", path.as_bytes()].concat()
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes_gcm::aead::Aead;
    use hpke::OpModeS;

    fn client_seal(key: &SealKey, path: &str, msg: &[u8]) -> (String, [u8; 32]) {
        let pk = <Dhkem as Kem>::PublicKey::from_bytes(&key.public).unwrap();
        let (enc, mut ctx) =
            hpke::setup_sender::<AesGcm256, HkdfSha256, Dhkem>(&OpModeS::Base, &pk, INFO).unwrap();
        let ct = ctx.seal(msg, &aad(&key.kid, path)).unwrap();
        let mut reply = [0; 32];
        ctx.export(REPLY_EXPORT, &mut reply).unwrap();
        let body = [enc.to_bytes().as_slice(), &ct].concat();
        (
            format!("{}.{}", key.kid, URL_SAFE_NO_PAD.encode(body)),
            reply,
        )
    }

    #[test]
    fn round_trip_with_reply() {
        let key = SealKey::derive(&[7; 32]);
        let (env, reply) = client_seal(&key, "/p", b"otp");
        let opened = key.open(&env, "/p").unwrap();
        assert_eq!(opened.plaintext, b"otp");

        let sealed = URL_SAFE_NO_PAD.decode(opened.reply.seal(b"token")).unwrap();
        let (nonce, ct) = sealed.split_at(NONCE_LEN);
        let pt = Aes256Gcm::new(&reply.into())
            .decrypt(&Nonce::try_from(nonce).unwrap(), ct)
            .unwrap();
        assert_eq!(pt, b"token");
    }

    #[test]
    fn path_is_bound() {
        let key = SealKey::derive(&[7; 32]);
        let (env, _) = client_seal(&key, "/a", b"x");
        assert_eq!(key.open(&env, "/b").err(), Some(SealError::Malformed));
    }

    #[test]
    fn unknown_kid() {
        let old = SealKey::derive(&[1; 32]);
        let new = SealKey::derive(&[2; 32]);
        let (env, _) = client_seal(&old, "/p", b"x");
        assert_eq!(new.open(&env, "/p").err(), Some(SealError::UnknownKid));
    }

    // Produced by frontend/src/lib/seal.ts with HPKE DeriveKeyPair([7; 32]).
    #[test]
    fn opens_browser_envelope() {
        let key = SealKey::derive(&[7; 32]);
        assert_eq!(
            URL_SAFE_NO_PAD.encode(&key.public),
            "X9R2M7XkP8p7rRv75CT-rLF12dTUow8Wbb0wY28LRGs"
        );
        let env = "ShCovs85uTM.O5MkMd6TbE-P59NLdjm5RN-s1Wxk_lafiw2FI3EuzAwtOsS530Z9jM0ZB6S3giLtiMazGGkL3hq8Emqh2bMV0Ytiw9Q_VGnrZpNAfCKZ5MTHcpEo";
        let opened = key.open(env, "/api/v1/ddg/login").unwrap();
        assert_eq!(opened.plaintext, br#"{"otp":"one two","ts":1700000000000}"#);
    }

    #[test]
    fn deterministic_key() {
        assert_eq!(
            SealKey::derive(&[3; 32]).public,
            SealKey::derive(&[3; 32]).public
        );
    }
}
