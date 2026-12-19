const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();
const PAD = 256;
const IV_LEN = 12;

type Bytes = Uint8Array<ArrayBuffer>;

export async function prfSalt(): Promise<Bytes> {
    return new Uint8Array(await subtle.digest("SHA-256", te.encode("eider prf v1")));
}

export function random(n: number): Bytes {
    return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export async function kekFromPrf(prf: BufferSource): Promise<CryptoKey> {
    const base = await subtle.importKey("raw", prf, "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: te.encode("eider kek v1") },
        base,
        { name: "AES-KW", length: 256 },
        false,
        ["wrapKey", "unwrapKey"],
    );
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

// Pad to a 256-byte bucket: every common row (creation, edit, status, sign-in) looks the same size.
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

// Binds each item to its user; the identity inside the authenticated plaintext binds the rest.
export function itemAad(userId: string): string {
    return userId;
}
