// Key hierarchy: PRF output -> KEK (HKDF-SHA256) -> wraps DEK (AES-KW) -> seals items (AES-256-GCM).
// Checked against node:crypto, which shares no code with the WebCrypto calls in crypto.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import { itemAad, kekFromPrf, newDek, openItem, prfSalt, random, sealItem, unwrapDek, wrapDek } from "./crypto.ts";

const subtle = globalThis.crypto.subtle;
const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("hex");

test("prf salt is pinned; changing it locks every user out", async () => {
    assert.equal(hex(await prfSalt()), "aecf10497b7fa64d5e016f20954294532f717b0453e2fff81fdce0c7e5f489b3");
});

test("kek is HKDF-SHA256 of the prf output and wraps the dek with AES-KW", async () => {
    const prf = random(32);
    const raw = random(32);
    const dek = await subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
    const wrapped = await wrapDek(dek, await kekFromPrf(prf));
    const kek = Buffer.from(hkdfSync("sha256", prf, new Uint8Array(), "eider kek v1", 32));
    const kw = createCipheriv("id-aes256-wrap", kek, Buffer.from("a6a6a6a6a6a6a6a6", "hex"));
    assert.equal(hex(wrapped), hex(Buffer.concat([kw.update(raw), kw.final()])));
});

test("each passkey re-derives its own kek; another passkey's kek cannot unwrap", async () => {
    const prf = random(32);
    const dek = await newDek();
    const wrapped = await wrapDek(dek, await kekFromPrf(prf));
    await unwrapDek(wrapped, await kekFromPrf(prf.slice()));
    await assert.rejects(unwrapDek(wrapped, await kekFromPrf(random(32))));
    const tampered = wrapped.slice();
    tampered[5] ^= 1;
    await assert.rejects(unwrapDek(tampered, await kekFromPrf(prf)));
});

test("keys stay inside WebCrypto unless a new passkey needs the dek", async () => {
    const kek = await kekFromPrf(random(32));
    assert.equal(kek.extractable, false);
    assert.deepEqual([...kek.usages].sort(), ["unwrapKey", "wrapKey"]);
    await assert.rejects(subtle.exportKey("raw", kek));
    const wrapped = await wrapDek(await newDek(), kek);
    const dek = await unwrapDek(wrapped, kek);
    assert.equal(dek.extractable, false);
    await assert.rejects(subtle.exportKey("raw", dek));
    assert.equal((await unwrapDek(wrapped, kek, true)).extractable, true);
});

test("items are AES-256-GCM with iv first, tag last and the user id as aad", async () => {
    const raw = random(32);
    const dek = await subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    const json = '{"type":"alias"}';
    const ct = await sealItem(dek, itemAad("user-1"), json);
    const d = createDecipheriv("aes-256-gcm", raw, ct.subarray(0, 12));
    d.setAAD(Buffer.from("user-1"));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const pt = Buffer.concat([d.update(ct.subarray(12, ct.length - 16)), d.final()]);
    assert.equal(pt.length, 512);
    assert.equal(pt.toString().trimEnd(), json);
    assert.ok(pt.subarray(json.length).every((b) => b === 0x20));
});

test("padding hides lengths inside 512-byte buckets and round-trips exactly", async () => {
    const dek = await newDek();
    for (const [n, bucket] of [[0, 512], [1, 512], [511, 512], [512, 1024], [1023, 1024], [1024, 1536]]) {
        const json = "x".repeat(n);
        const ct = await sealItem(dek, "u", json);
        assert.equal(ct.length, 12 + bucket + 16, `length ${n}`);
        assert.equal(await openItem(dek, "u", ct), json);
    }
});

test("a sealed item opens only for its user, unmodified", async () => {
    const dek = await newDek();
    const a = await sealItem(dek, itemAad("alice"), "{}");
    const b = await sealItem(dek, itemAad("alice"), "{}");
    assert.notEqual(hex(a.subarray(0, 12)), hex(b.subarray(0, 12)), "fresh iv per item");
    await assert.rejects(openItem(dek, itemAad("bob"), a));
    for (const i of [0, 20, a.length - 1]) {
        const t = a.slice();
        t[i] ^= 1;
        await assert.rejects(openItem(dek, itemAad("alice"), t));
    }
});
