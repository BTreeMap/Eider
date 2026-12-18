import { test } from "node:test";
import assert from "node:assert/strict";
import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { decode, encode } from "./b64.ts";
import { random } from "./crypto.ts";
import { openReply, seal } from "./seal.ts";
import { mailto, replyAddress } from "./compose.ts";
import { address, apply, emptyState, firstArrivals, keepsIdentity, overlay, parseBody, signedIn, username, type Alias } from "./vault.ts";

test("base64url round trip", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33]) {
        const bytes = random(n);
        assert.deepEqual(decode(encode(bytes)), bytes);
        assert.doesNotMatch(encode(bytes), /[+/=]/);
    }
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
    assert.equal(mailto("jane_at_example.com_quiet-river@duck.com"), "mailto:jane_at_example.com_quiet-river@duck.com");
    assert.equal(mailto(replyAddress("j+news?x#y@example.com", "quiet-river")!), "mailto:j%2Bnews%3Fx%23y_at_example.com_quiet-river@duck.com");
});

const alias = (over: Partial<Alias> = {}): Alias => ({
    type: "alias",
    address: address("quiet-river")!,
    account: username("alice")!,
    created: 1,
    label: "",
    notes: "",
    active: null,
    ...over,
});

test("usernames and addresses are normalized and validated", () => {
    assert.equal(username(" Alice@duck.com "), "alice");
    assert.equal(username("al-ice"), null);
    assert.equal(address("Quiet-River"), "quiet-river@duck.com");
    assert.equal(address("quiet-river@duck.com"), "quiet-river@duck.com");
    assert.equal(address("bad local"), null);
});

test("the newest row per identity wins", () => {
    const s = emptyState();
    apply(s, alias({ label: "one" }));
    apply(s, alias({ address: address("other")! }));
    apply(s, alias({ label: "two" }));
    assert.equal(s.aliases.size, 2);
    assert.equal(s.aliases.get(address("quiet-river")!)!.label, "two");
});

test("a save posted twice counts only where it first arrived", () => {
    const save = (iv: string, rest: string) => ({ ciphertext: iv.padEnd(16, "A") + rest });
    const [v1, v2] = [save("first", "label-one"), save("second", "label-two")];
    const seen = new Set<string>();
    assert.deepEqual(firstArrivals([v1, v2], seen), [v1, v2]);
    assert.deepEqual(firstArrivals([v1, save("third", "x")], seen), [save("third", "x")], "a late copy of v1 is ignored, so v2 stays newest");
    assert.deepEqual(firstArrivals([v1], new Set()), [v1], "a fresh set starts over, as after a reset");
});

test("pending edits win over server rows without changing them", () => {
    const base = emptyState();
    apply(base, alias({ label: "server" }));
    const view = overlay(base, [null, alias({ label: "pending" }), alias({ address: address("new")! })]);
    assert.equal(view.aliases.get(address("quiet-river")!)!.label, "pending");
    assert.equal(view.aliases.size, 2);
    assert.equal(base.aliases.get(address("quiet-river")!)!.label, "server");
    assert.equal(base.aliases.size, 1);
});

test("an alias keeps its account and creation time", () => {
    assert.ok(keepsIdentity(alias(), alias({ label: "new", active: false })));
    assert.ok(!keepsIdentity(alias(), alias({ account: username("bob")! })));
    assert.ok(!keepsIdentity(alias(), alias({ created: 2 })));
});

test("signing in again refreshes credentials and keeps label and archive flag", () => {
    const fresh = { username: username("alice")!, token: "t2", email: "a@b.c" };
    assert.deepEqual(signedIn(undefined, fresh), { type: "account", label: "alice", archived: false, ...fresh });
    const prev = { ...signedIn(undefined, { ...fresh, token: "t1" }), label: "Work", archived: true };
    assert.deepEqual(signedIn(prev, fresh), { ...prev, token: "t2" });
});

test("parseBody accepts only well-formed bodies", () => {
    const a = alias({ label: "x" });
    assert.deepEqual(parseBody(JSON.stringify({ ...a, extra: 1 })), a);
    assert.equal(parseBody(JSON.stringify({ ...a, address: "Quiet-River@duck.com" })), null);
    assert.equal(parseBody(JSON.stringify({ ...a, created: "1" })), null);
    assert.equal(parseBody(JSON.stringify({ type: "account", username: "alice", token: "t", email: "", label: "" })), null);
    assert.equal(parseBody("null"), null);
    assert.equal(parseBody("{"), null);
});
