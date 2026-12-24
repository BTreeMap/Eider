//! Passkey in software: answers challenges as authenticator and browser do.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const ORIGIN: &str = "http://localhost:8080";
pub const DOMAIN: &str = "localhost";

// User present and verified, synced.
pub const VERIFIED: u8 = 0b0001_1101;
pub const PRESENT: u8 = 0b0001_1001;
const CARRIES_KEY: u8 = 0b0100_0000;

pub struct Authenticator {
    key: SigningKey,
    id: Uuid,
}

fn b64(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn client_data(kind: &str, options: &Value, origin: &str) -> Vec<u8> {
    let challenge = &options["publicKey"]["challenge"];
    json!({"type": kind, "challenge": challenge, "origin": origin})
        .to_string()
        .into_bytes()
}

fn data(domain: &str, flags: u8) -> Vec<u8> {
    let counter = [0; 4];
    [&Sha256::digest(domain)[..], &[flags], &counter].concat()
}

impl Authenticator {
    pub fn new() -> Self {
        let id = Uuid::new_v4();
        let key = SigningKey::from_slice(&Sha256::digest(id)).unwrap();
        Self { key, id }
    }

    pub fn create(&self, options: &Value) -> Value {
        let point = self.key.verifying_key().to_sec1_point(false);
        let (x, y) = (point.x().unwrap(), point.y().unwrap());
        // COSE: EC2, ES256, P-256
        let key = [
            &b"\xa5\x01\x02\x03\x26\x20\x01\x21\x58\x20"[..],
            x,
            b"\x22\x58\x20",
            y,
        ]
        .concat();
        let aaguid = [0; 16];
        let data = [
            &data(DOMAIN, VERIFIED | CARRIES_KEY)[..],
            &aaguid,
            &[0, 16],
            self.id.as_bytes(),
            &key,
        ]
        .concat();
        let attestation = [
            &b"\xa3\x63fmt\x64none\x67attStmt\xa0\x68authData\x58"[..],
            &[data.len() as u8],
            &data,
        ]
        .concat();
        let response = json!({
            "attestationObject": b64(attestation),
            "clientDataJSON": b64(client_data("webauthn.create", options, ORIGIN)),
        });
        self.credential(response)
    }

    pub fn get(&self, options: &Value, user: Uuid) -> Value {
        self.get_at(options, user, DOMAIN, ORIGIN, VERIFIED)
    }

    pub fn get_at(
        &self,
        options: &Value,
        user: Uuid,
        domain: &str,
        origin: &str,
        flags: u8,
    ) -> Value {
        let data = data(domain, flags);
        let client = client_data("webauthn.get", options, origin);
        let signed = [&data[..], &Sha256::digest(&client)].concat();
        let signature: Signature = self.key.sign(&signed);
        let response = json!({
            "authenticatorData": b64(data),
            "clientDataJSON": b64(client),
            "signature": b64(signature.to_der()),
            "userHandle": b64(user),
        });
        self.credential(response)
    }

    fn credential(&self, response: Value) -> Value {
        json!({"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "response": response})
    }
}
