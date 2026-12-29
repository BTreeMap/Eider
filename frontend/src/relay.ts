import { api, ApiError } from "./api.ts";
import { decode } from "./lib/b64.ts";
import { openReply, seal, type SealKey, type Sealed } from "./lib/seal.ts";

// Once per page. Again if that failed, or if `kid` is refused: server's secret changed.
let key: Promise<SealKey> | undefined;

function sealKey(): Promise<SealKey> {
    key ??= api<{ kid: string; public_key: string }>("GET", "/seal-key").then(
        ({ kid, public_key }) => ({ kid, publicKey: decode(public_key) }),
        (e) => {
            key = undefined;
            throw e;
        },
    );
    return key;
}

async function call<T>(op: string, secret: object, plain: object = {}, isAgain = false): Promise<{ body: T; sealed: Sealed }> {
    const sealed = await seal(await sealKey(), `/api/v1/ddg/${op}`, secret);
    try {
        const body = await api<T>("POST", `/ddg/${op}`, { ...plain, sealed: sealed.envelope });
        return { body, sealed };
    } catch (e) {
        if (isAgain || !(e instanceof ApiError && e.code === "unknown_kid")) throw e;
        key = undefined;
        return call(op, secret, plain, true);
    }
}

export interface DdgAccount {
    access_token: string;
    email: string;
    username: string;
}

// Whoever signs in has no use for "signed out".
const refused = (words: string) => (e: unknown) => {
    throw e instanceof ApiError && e.isRefused ? new Error(words) : e;
};

export const ddg = {
    // While person still types: call that follows takes one round trip less.
    prepare: () => void sealKey().catch(() => {}),

    loginLink: (username: string) => api<void>("POST", "/ddg/loginlink", { username }).catch(refused("Refused by DuckDuckGo")),

    async login(username: string, otp: string): Promise<DdgAccount> {
        const { body, sealed } = await call<{ sealed: string }>("login", { otp }, { username }).catch(refused("Invalid or expired"));
        return (await openReply(sealed.reply, body.sealed)) as DdgAccount;
    },

    async generate(token: string): Promise<string> {
        return (await call<{ address: string }>("generate", { token })).body.address;
    },

    // Null: address is not on this account.
    async setActive(token: string, address: string, active: boolean): Promise<boolean | null> {
        return (await call<{ active: boolean | null }>("status", { token, active }, { address })).body.active;
    },
};
