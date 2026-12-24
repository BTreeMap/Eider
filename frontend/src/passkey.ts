import { decode } from "./lib/b64.ts";
import { assertion, attestation, prfOutput, type Json } from "./lib/credential.ts";
import { prfSalt, random } from "./lib/crypto.ts";

export interface Ceremony {
    credential: Json;
    prf: ArrayBuffer;
}

const NO_PRF = "This provider does not support WebAuthn PRF. Use another.";

// `closed`: by person or timeout, who knows it. Else browser never showed prompt.
export class NoAnswer extends Error {
    readonly closed: boolean;

    constructor(closed: boolean) {
        super("The browser did not show the passkey prompt.");
        this.closed = closed;
    }
}

// ms. No person closes a prompt faster.
const SEEN = 500;

async function prompt(ask: () => Promise<Credential | null>): Promise<PublicKeyCredential | null> {
    const asked = performance.now();
    try {
        return (await ask()) as PublicKeyCredential | null;
    } catch (e) {
        throw e instanceof DOMException && e.name === "NotAllowedError" ? new NoAnswer(performance.now() - asked > SEEN) : e;
    }
}

function descriptors(list: Json[] | undefined): PublicKeyCredentialDescriptor[] | undefined {
    return list?.map((c) => ({ type: "public-key", id: decode(c.id), transports: c.transports }));
}

export async function create(options: Json): Promise<Ceremony> {
    const pk = options.publicKey;
    const salt = await prfSalt();
    const cred = await prompt(() =>
        navigator.credentials.create({
            publicKey: {
                ...pk,
                challenge: decode(pk.challenge),
                user: { ...pk.user, id: decode(pk.user.id) },
                excludeCredentials: descriptors(pk.excludeCredentials),
                authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
                extensions: { ...pk.extensions, prf: { eval: { first: salt } } },
            },
        }),
    );
    if (!cred) throw new Error("No passkey was created.");
    let prf = prfOutput(cred);
    if (!prf) {
        if (!cred.getClientExtensionResults().prf?.enabled) throw new Error(NO_PRF);
        const probe = await prompt(() =>
            navigator.credentials.get({
                publicKey: {
                    challenge: random(32),
                    rpId: pk.rp.id,
                    allowCredentials: [{ type: "public-key", id: cred.rawId }],
                    userVerification: "required",
                    extensions: { prf: { eval: { first: salt } } },
                },
            }),
        );
        prf = probe ? prfOutput(probe) : undefined;
        if (!prf) throw new Error(NO_PRF);
    }
    return { credential: attestation(cred), prf };
}

export async function get(options: Json): Promise<Ceremony> {
    const pk = options.publicKey;
    const first = await prfSalt();
    const cred = await prompt(() =>
        navigator.credentials.get({
            publicKey: {
                ...pk,
                challenge: decode(pk.challenge),
                allowCredentials: descriptors(pk.allowCredentials),
                extensions: { ...pk.extensions, prf: { eval: { first } } },
            },
        }),
    );
    if (!cred) throw new Error("No passkey was chosen.");
    const prf = prfOutput(cred);
    if (!prf) throw new Error(NO_PRF);
    return { credential: assertion(cred), prf };
}
