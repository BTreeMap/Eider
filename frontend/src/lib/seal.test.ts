import { test } from "node:test";
import assert from "node:assert/strict";
import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { decode, encode } from "./b64.ts";
import { random } from "./crypto.ts";
import { openReply, seal } from "./seal.ts";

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
