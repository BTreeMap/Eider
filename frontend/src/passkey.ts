import { decode, encode } from "./lib/b64.ts";
import { prfSalt, random } from "./lib/crypto.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;

export interface Ceremony {
    credential: Json;
    prf: ArrayBuffer;
}

const NO_PRF = "This passkey provider cannot derive keys (WebAuthn PRF). Use iCloud Keychain, Google Password Manager or Windows Hello on a current OS.";

function descriptors(list: Json[] | undefined): PublicKeyCredentialDescriptor[] | undefined {
    return list?.map((c) => ({ type: "public-key", id: decode(c.id), transports: c.transports }));
}

function prfOutput(cred: PublicKeyCredential): ArrayBuffer | undefined {
    const first = cred.getClientExtensionResults().prf?.results?.first;
    if (!first || first instanceof ArrayBuffer) return first;
    return new Uint8Array(first.buffer, first.byteOffset, first.byteLength).slice().buffer;
}

// Built field by field so PRF output can never reach the server.
function attestation(cred: PublicKeyCredential): Json {
    const r = cred.response as AuthenticatorAttestationResponse;
    return {
        id: cred.id,
        rawId: encode(cred.rawId),
        type: cred.type,
        response: { attestationObject: encode(r.attestationObject), clientDataJSON: encode(r.clientDataJSON) },
        extensions: {},
    };
}

function assertion(cred: PublicKeyCredential): Json {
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

export async function create(options: Json): Promise<Ceremony> {
    const pk = options.publicKey;
    const salt = await prfSalt();
    const cred = (await navigator.credentials.create({
        publicKey: {
            ...pk,
            challenge: decode(pk.challenge),
            user: { ...pk.user, id: decode(pk.user.id) },
            excludeCredentials: descriptors(pk.excludeCredentials),
            authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
            extensions: { ...pk.extensions, prf: { eval: { first: salt } } },
        },
    })) as PublicKeyCredential | null;
    if (!cred) throw new Error("No passkey was created.");
    let prf = prfOutput(cred);
    if (!prf) {
        if (!cred.getClientExtensionResults().prf?.enabled) throw new Error(NO_PRF);
        const probe = (await navigator.credentials.get({
            publicKey: {
                challenge: random(32),
                rpId: pk.rp.id,
                allowCredentials: [{ type: "public-key", id: cred.rawId }],
                userVerification: "required",
                extensions: { prf: { eval: { first: salt } } },
            },
        })) as PublicKeyCredential | null;
        prf = probe ? prfOutput(probe) : undefined;
        if (!prf) throw new Error(NO_PRF);
    }
    return { credential: attestation(cred), prf };
}

export async function get(options: Json): Promise<Ceremony> {
    const pk = options.publicKey;
    const cred = (await navigator.credentials.get({
        publicKey: {
            ...pk,
            challenge: decode(pk.challenge),
            allowCredentials: descriptors(pk.allowCredentials),
            extensions: { ...pk.extensions, prf: { eval: { first: await prfSalt() } } },
        },
    })) as PublicKeyCredential | null;
    if (!cred) throw new Error("No passkey was chosen.");
    const prf = prfOutput(cred);
    if (!prf) throw new Error(NO_PRF);
    return { credential: assertion(cred), prf };
}
