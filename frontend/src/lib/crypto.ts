import { base32, unbase32 } from "./b64.ts";

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();
const PAD = 512;
const IV_LEN = 12;

type Bytes = Uint8Array<ArrayBuffer>;

export async function prfSalt(): Promise<Bytes> {
    return new Uint8Array(await subtle.digest("SHA-256", te.encode("eider prf v1")));
}

export function random(n: number): Bytes {
    return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

async function hkdf(ikm: BufferSource, info: string): Promise<CryptoKey> {
    const base = await subtle.importKey("raw", ikm, "HKDF", false, ["deriveKey", "deriveBits"]);
    return subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: te.encode(info) },
        base,
        { name: "AES-KW", length: 256 },
        false,
        ["wrapKey", "unwrapKey"],
    );
}

export function kekFromPrf(prf: BufferSource): Promise<CryptoKey> {
    return hkdf(prf, "eider kek v1");
}

export function newDek(): Promise<CryptoKey> {
    return subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

export async function wrapDek(dek: CryptoKey, kek: CryptoKey): Promise<Bytes> {
    return new Uint8Array(await subtle.wrapKey("raw", dek, kek, "AES-KW"));
}

export function unwrapDek(wrapped: Bytes, kek: CryptoKey, extractable = false): Promise<CryptoKey> {
    return subtle.unwrapKey("raw", wrapped, kek, "AES-KW", "AES-GCM", extractable, ["encrypt", "decrypt"]);
}

// Pad to a bucket so the server cannot tell accounts from aliases by size.
export async function sealItem(dek: CryptoKey, aad: string, json: string): Promise<Bytes> {
    const raw = te.encode(json);
    const padded = new Uint8Array(Math.ceil((raw.length + 1) / PAD) * PAD).fill(0x20);
    padded.set(raw);
    const iv = random(IV_LEN);
    const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, dek, padded);
    const out = new Uint8Array(IV_LEN + ct.byteLength);
    out.set(iv);
    out.set(new Uint8Array(ct), IV_LEN);
    return out;
}

export async function openItem(dek: CryptoKey, aad: string, data: Bytes): Promise<string> {
    const pt = await subtle.decrypt(
        { name: "AES-GCM", iv: data.subarray(0, IV_LEN), additionalData: te.encode(aad) },
        dek,
        data.subarray(IV_LEN),
    );
    return td.decode(pt).trimEnd();
}

export function itemAad(userId: string, itemId: string, version: number): string {
    return `${userId}:${itemId}:${version}`;
}

export function uuidBytes(id: string): Bytes {
    const hex = id.replaceAll("-", "");
    return new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)));
}

export function uuidString(bytes: Uint8Array): string {
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Recovery code: base32(user id ‖ 128-bit secret), grouped for reading aloud.
export function recoveryCode(userId: string, secret: Bytes): string {
    const bytes = new Uint8Array(32);
    bytes.set(uuidBytes(userId));
    bytes.set(secret, 16);
    return base32(bytes).match(/.{1,4}/g)!.join("-");
}

export function parseRecoveryCode(code: string): { userId: string; secret: Bytes } | null {
    const bytes = unbase32(code);
    if (!bytes || bytes.length !== 32) return null;
    return { userId: uuidString(bytes.subarray(0, 16)), secret: bytes.slice(16) };
}

export async function recoveryKeys(secret: Bytes): Promise<{ wrap: CryptoKey; auth: Bytes }> {
    const base = await subtle.importKey("raw", secret, "HKDF", false, ["deriveKey", "deriveBits"]);
    const auth = await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: te.encode("eider recovery auth v1") },
        base,
        256,
    );
    return { wrap: await hkdf(secret, "eider recovery wrap v1"), auth: new Uint8Array(auth) };
}
