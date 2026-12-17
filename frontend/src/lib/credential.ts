import { encode } from "./b64.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = Record<string, any>;

export function prfOutput(cred: PublicKeyCredential): ArrayBuffer | undefined {
    const first = cred.getClientExtensionResults().prf?.results?.first;
    if (!first || first instanceof ArrayBuffer) return first;
    return new Uint8Array(first.buffer, first.byteOffset, first.byteLength).slice().buffer;
}

// Built field by field, with no extension results, so PRF output can never reach the server.
export function attestation(cred: PublicKeyCredential): Json {
    const r = cred.response as AuthenticatorAttestationResponse;
    return {
        id: cred.id,
        rawId: encode(cred.rawId),
        type: cred.type,
        response: { attestationObject: encode(r.attestationObject), clientDataJSON: encode(r.clientDataJSON) },
        extensions: {},
    };
}

export function assertion(cred: PublicKeyCredential): Json {
    const r = cred.response as AuthenticatorAssertionResponse;
    return {
        id: cred.id,
        rawId: encode(cred.rawId),
        type: cred.type,
        response: {
            authenticatorData: encode(r.authenticatorData),
            clientDataJSON: encode(r.clientDataJSON),
            signature: encode(r.signature),
            userHandle: r.userHandle ? encode(r.userHandle) : null,
        },
        extensions: {},
    };
}
