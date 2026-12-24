import { api, ApiError } from "./api.ts";
import { decode } from "./lib/b64.ts";
import { openReply, seal, type SealKey, type Sealed } from "./lib/seal.ts";

// Fetched again once if `kid` is refused: server's secret changed.
let key: Promise<SealKey> | null = null;

function sealKey(refetch: boolean): Promise<SealKey> {
    if (!key || refetch) {
        key = api<{ kid: string; public_key: string }>("GET", "/seal-key").then((k) => ({ kid: k.kid, publicKey: decode(k.public_key) }));
    }
    return key;
}

async function call<T>(op: string, secret: object, plain: object = {}): Promise<{ body: T; sealed: Sealed }> {
    const path = `/api/v1/ddg/${op}`;
    for (const refetch of [false, true]) {
        const sealed = await seal(await sealKey(refetch), path, secret);
        try {
            const body = await api<T>("POST", `/ddg/${op}`, { ...plain, sealed: sealed.envelope });
            return { body, sealed };
        } catch (e) {
            if (!(e instanceof ApiError && e.code === "unknown_kid") || refetch) throw e;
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
        const { body, sealed } = await call<{ sealed: string }>("login", { otp }, { username }).catch((e: unknown) => {
            throw e instanceof ApiError && e.isRefused ? new Error("Invalid or expired") : e;
        });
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
