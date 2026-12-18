import { test } from "node:test";
import assert from "node:assert/strict";
import { encode } from "./b64.ts";
import { assertion, attestation, prfOutput } from "./credential.ts";

const bytes = (fill: number, n = 32) => new Uint8Array(n).fill(fill);
const secret = bytes(0xab);

// A credential whose extension results carry a PRF output, as browsers return them.
function credential(response: object, first: BufferSource = secret) {
    return {
        id: "cred",
        rawId: bytes(1, 16).buffer,
        type: "public-key",
        response,
        getClientExtensionResults: () => ({ prf: { enabled: true, results: { first } }, credProps: { rk: true } }),
    } as unknown as PublicKeyCredential;
}

function assertNoSecret(json: object) {
    const text = JSON.stringify(json);
    for (const form of [encode(secret), btoa(String.fromCharCode(...secret)), "prf", "results"]) assert.ok(!text.includes(form), form);
}

test("attestation sent to the server carries no extension results", () => {
    const cred = credential({ attestationObject: bytes(2).buffer, clientDataJSON: bytes(3).buffer });
    const json = attestation(cred);
    assert.deepEqual(json, {
        id: "cred",
        rawId: encode(bytes(1, 16)),
        type: "public-key",
        response: { attestationObject: encode(bytes(2)), clientDataJSON: encode(bytes(3)) },
        extensions: {},
    });
    assertNoSecret(json);
});

test("assertion sent to the server carries no extension results", () => {
    const response = { authenticatorData: bytes(4).buffer, clientDataJSON: bytes(5).buffer, signature: bytes(6).buffer, userHandle: bytes(7, 16).buffer };
    const json = assertion(credential(response));
    assert.deepEqual(json, {
        id: "cred",
        rawId: encode(bytes(1, 16)),
        type: "public-key",
        response: {
            authenticatorData: encode(bytes(4)),
            clientDataJSON: encode(bytes(5)),
            signature: encode(bytes(6)),
            userHandle: encode(bytes(7, 16)),
        },
        extensions: {},
    });
    assertNoSecret(json);
    assert.equal(assertion(credential({ ...response, userHandle: null })).response.userHandle, null);
});

test("prf output is read from a buffer or a view into one", () => {
    assert.deepEqual(new Uint8Array(prfOutput(credential({}))!), secret);
    const backing = new Uint8Array(64).fill(9);
    backing.set(secret, 16);
    const out = prfOutput(credential({}, new Uint8Array(backing.buffer, 16, 32)))!;
    assert.deepEqual(new Uint8Array(out), secret);
    assert.equal(out.byteLength, 32);
    const none = { ...credential({}), getClientExtensionResults: () => ({}) } as unknown as PublicKeyCredential;
    assert.equal(prfOutput(none), undefined);
});
