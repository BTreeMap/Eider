import { test } from "node:test";
import assert from "node:assert/strict";
import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { base32, decode, encode, unbase32 } from "./b64.ts";
import {
    itemAad,
    kekFromPrf,
    newDek,
    openItem,
    parseRecoveryCode,
    random,
    recoveryCode,
    recoveryKeys,
    sealItem,
    unwrapDek,
    wrapDek,
} from "./crypto.ts";
import { openReply, seal } from "./seal.ts";
import { replyAddress } from "./compose.ts";
import { fold, keepsFixedFields, type Alias } from "./vault.ts";

test("base64url round trip", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33]) {
        const bytes = random(n);
        assert.deepEqual(decode(encode(bytes)), bytes);
        assert.doesNotMatch(encode(bytes), /[+/=]/);
    }
});

test("base32 round trip", () => {
    const bytes = random(32);
    assert.deepEqual(unbase32(base32(bytes)), bytes);
    assert.equal(unbase32("not*base32"), null);
});

test("dek wraps under prf kek and opens items bound to aad", async () => {
    const kek = await kekFromPrf(random(32));
    const dek = await newDek();
    const opened = await unwrapDek(await wrapDek(dek, kek), kek);
    const aad = itemAad("u", "i", 1);
    const ct = await sealItem(dek, aad, '{"a":1}');
    assert.equal(ct.length, 12 + 512 + 16);
    assert.equal(await openItem(opened, aad, ct), '{"a":1}');
    await assert.rejects(openItem(opened, itemAad("u", "i", 2), ct));
    await assert.rejects(unwrapDek(await wrapDek(dek, kek), await kekFromPrf(random(32))));
});

test("recovery code carries user id and secret", async () => {
    const user = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const secret = random(16);
    const code = recoveryCode(user, secret);
    assert.match(code, /^([A-Z2-7]{4}-)+[A-Z2-7]{1,4}$/);
    const parsed = parseRecoveryCode(code.toLowerCase());
    assert.equal(parsed?.userId, user);
    assert.deepEqual(parsed?.secret, secret);
    assert.equal(parseRecoveryCode("AAAA"), null);
    const a = await recoveryKeys(secret);
    const b = await recoveryKeys(secret);
    assert.deepEqual(a.auth, b.auth);
});

test("sealed fields open with the server's construction", async () => {
    const suite = new CipherSuite({
        kem: new DhkemX25519HkdfSha256(),
        kdf: new HkdfSha256(),
        aead: new Aes256Gcm(),
    });
    const pair = await suite.kem.generateKeyPair();
    const publicKey = new Uint8Array(await suite.kem.serializePublicKey(pair.publicKey));
    const { envelope, reply } = await seal({ kid: "k1", publicKey }, "/p", { otp: "a b" }, 42);
    const [kid, body] = envelope.split(".");
    assert.equal(kid, "k1");
    const bytes = decode(body);
    const te = new TextEncoder();
    const recipient = await suite.createRecipientContext({
        recipientKey: pair.privateKey,
        enc: bytes.slice(0, 32).buffer,
        info: te.encode("eider relay v1"),
    });
    const pt = await recipient.open(bytes.slice(32).buffer, te.encode("k1\0/p"));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(pt)), { otp: "a b", ts: 42 });

    const key = await recipient.export(te.encode("eider reply v1"), 32);
    const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
    const iv = random(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, te.encode('{"t":1}')));
    const sealed = new Uint8Array(12 + ct.length);
    sealed.set(iv);
    sealed.set(ct, 12);
    assert.deepEqual(await openReply(reply, encode(sealed)), { t: 1 });
});

test("reply address", () => {
    assert.equal(replyAddress("Jane@Example.com", "quiet-river"), "jane_at_example.com_quiet-river@duck.com");
    assert.equal(replyAddress("jane@example.com", "quiet-river@duck.com"), "jane_at_example.com_quiet-river@duck.com");
    assert.equal(replyAddress("not-an-email", "x"), null);
    assert.equal(replyAddress("a@b.co", "bad local"), null);
});

const alias = (over: Partial<Alias> = {}): Alias => ({
    type: "alias",
    address: "a@duck.com",
    account: "acc",
    created: 1,
    label: "",
    notes: "",
    active: null,
    checked: null,
    ...over,
});

test("fold keeps the highest version", () => {
    const m = fold([
        { id: "x", version: 1, body: alias({ label: "one" }) },
        { id: "x", version: 3, body: alias({ label: "three" }) },
        { id: "x", version: 2, body: alias({ label: "two" }) },
    ]);
    assert.equal((m.get("x")?.body as Alias).label, "three");
});

test("aliases keep their address forever", () => {
    assert.ok(keepsFixedFields(alias(), alias({ label: "new", active: false })));
    assert.ok(!keepsFixedFields(alias(), alias({ address: "b@duck.com" })));
    assert.ok(!keepsFixedFields(alias(), alias({ account: "other" })));
});
