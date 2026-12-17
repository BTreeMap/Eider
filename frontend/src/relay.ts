import { api, ApiError } from "./api.ts";
import { decode } from "./lib/b64.ts";
import { openReply, seal, type SealKey, type Sealed } from "./lib/seal.ts";

let key: Promise<SealKey> | null = null;

function sealKey(reload: boolean): Promise<SealKey> {
    if (!key || reload) {
        key = fetch("/api/v1/seal-key", { cache: reload ? "reload" : "default" })
            .then((r) => r.json())
            .then((k: { kid: string; public_key: string }) => ({ kid: k.kid, publicKey: decode(k.public_key) }));
    }
    return key;
}

async function call<T>(op: string, secret: object, plain: object = {}): Promise<{ body: T; sealed: Sealed }> {
    const path = `/api/v1/ddg/${op}`;
    for (const reload of [false, true]) {
        const sealed = await seal(await sealKey(reload), path, secret);
        try {
            const body = await api<T>("POST", `/ddg/${op}`, { ...plain, sealed: sealed.envelope });
            return { body, sealed };
        } catch (e) {
            if (!(e instanceof ApiError && e.code === "unknown_kid") || reload) throw e;
        }
    }
    throw new Error("unreachable");
}

export interface DdgAccount {
    access_token: string;
    email: string;
    username: string;
}

export const ddg = {
    loginLink: (username: string) => api<void>("POST", "/ddg/loginlink", { username }),

    async login(username: string, otp: string): Promise<DdgAccount> {
        const { body, sealed } = await call<{ sealed: string }>("login", { otp }, { username });
        return (await openReply(sealed.reply, body.sealed)) as DdgAccount;
    },

    async generate(token: string): Promise<string> {
        return (await call<{ address: string }>("generate", { token })).body.address;
    },

    async status(token: string, address: string): Promise<boolean | null> {
        return (await call<{ active: boolean | null }>("status", { token }, { address })).body.active;
    },
};
