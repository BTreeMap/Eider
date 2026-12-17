import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { decode, encode } from "./b64.ts";

const te = new TextEncoder();
const suite = new CipherSuite({
    kem: new DhkemX25519HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes256Gcm(),
});

export interface SealKey {
    kid: string;
    publicKey: Uint8Array<ArrayBuffer>;
}

export interface Sealed {
    envelope: string;
    reply: CryptoKey;
}

// Envelope "<kid>.<b64url(enc ‖ ct)>", matching the server's seal.rs.
export async function seal(key: SealKey, path: string, fields: object, now = Date.now()): Promise<Sealed> {
    const recipientPublicKey = await suite.kem.importKey("raw", key.publicKey.buffer, true);
    const sender = await suite.createSenderContext({ recipientPublicKey, info: te.encode("eider relay v1") });
    const aad = te.encode(`${key.kid}\0${path}`);
    const ct = await sender.seal(te.encode(JSON.stringify({ ...fields, ts: now })).buffer, aad.buffer);
    const exported = await sender.export(te.encode("eider reply v1").buffer, 32);
    const body = new Uint8Array(sender.enc.byteLength + ct.byteLength);
    body.set(new Uint8Array(sender.enc));
    body.set(new Uint8Array(ct), sender.enc.byteLength);
    const reply = await crypto.subtle.importKey("raw", exported, "AES-GCM", false, ["decrypt"]);
    return { envelope: `${key.kid}.${encode(body)}`, reply };
}

export async function openReply(reply: CryptoKey, sealed: string): Promise<unknown> {
    const bytes = decode(sealed);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, reply, bytes.subarray(12));
    return JSON.parse(new TextDecoder().decode(pt));
}
