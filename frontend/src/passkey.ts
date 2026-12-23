import { decode } from "./lib/b64.ts";
import { assertion, attestation, prfOutput, type Json } from "./lib/credential.ts";
import { prfSalt, random } from "./lib/crypto.ts";

export interface Ceremony {
    credential: Json;
    prf: ArrayBuffer;
}

const NO_PRF = "This passkey cannot encrypt a vault, because its provider does not support the WebAuthn PRF extension. Delete it at the provider and try another one, such as iCloud Keychain, Google Password Manager, 1Password, Bitwarden or a recent security key.";

function descriptors(list: Json[] | undefined): PublicKeyCredentialDescriptor[] | undefined {
    return list?.map((c) => ({ type: "public-key", id: decode(c.id), transports: c.transports }));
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
    if (!cred) throw new Error("No passkey was created. Try again.");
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
    if (!cred) throw new Error("No passkey was chosen. Try again.");
    const prf = prfOutput(cred);
    if (!prf) throw new Error(NO_PRF);
    return { credential: assertion(cred), prf };
}
