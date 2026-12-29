import { Invalid, SIZE, tooLong } from "noiseless";
import { api, ApiError } from "./api.ts";
import { decode, encode } from "./lib/b64.ts";
import { kekFromPrf, newDek, unwrapDek, wrapDek } from "./lib/crypto.ts";
import * as passkey from "./passkey.ts";
import type { Keys } from "./vault.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Options {
    options: any;
    ceremony: string;
}

function deviceLabel(): string {
    const ua = navigator.userAgent;
    const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : "Linux";
    return `${os} passkey`;
}

// All tabs share one cookie: late answer to a sign-out would delete the one that a sign-in got meanwhile.
export const alone = <T>(work: () => Promise<T>) => navigator.locks.request("session", work);

// `userId`: server refuses other account's passkey, session stays.
async function login(userId?: string) {
    const start = await api<Options>("POST", "/login/start", {});
    const { credential, prf } = await passkey.get(start.options);
    const answer = { ceremony: start.ceremony, credential, user_id: userId };
    const done = await alone(() => api<{ user_id: string; wrapped_dek: string }>("POST", "/login/finish", answer)).catch((e) => {
        throw e instanceof ApiError && e.code === "unauthorized" ? new Error("Unknown passkey") : e;
    });
    return { done, prf };
}

export async function signIn(): Promise<Keys> {
    const { done, prf } = await login();
    const kek = await kekFromPrf(prf);
    const wrappedDek = decode(done.wrapped_dek);
    return { userId: done.user_id, kek, wrappedDek, dek: await unwrapDek(wrappedDek, kek) };
}

async function enroll(start: Options, dek: CryptoKey): Promise<Keys> {
    const { credential, prf } = await passkey.create(start.options);
    const kek = await kekFromPrf(prf);
    const wrappedDek = await wrapDek(dek, kek);
    const answer = { ceremony: start.ceremony, credential, label: deviceLabel(), wrapped_dek: encode(wrappedDek) };
    const done = await alone(() => api<{ user_id: string }>("POST", "/register/finish", answer));
    return { userId: done.user_id, kek, wrappedDek, dek: await unwrapDek(wrappedDek, kek) };
}

export async function register(invite: string): Promise<Keys> {
    const start = await api<Options>("POST", "/register/start", { invite: invite.trim() }).catch((e) => {
        throw e instanceof ApiError && e.code === "unauthorized" ? new Invalid("invite", "Invalid or expired") : e;
    });
    return enroll(start, await newDek());
}

// Server wants session under two minutes old: sign in again.
async function fresh<T>(userId: string, op: () => Promise<T>): Promise<T> {
    try {
        return await op();
    } catch (e) {
        if (!(e instanceof ApiError && e.code === "reauth")) throw e;
        await login(userId);
        return op();
    }
}

export async function addPasskey(keys: Keys): Promise<void> {
    const dek = await unwrapDek(keys.wrappedDek, keys.kek, true);
    const start = await fresh(keys.userId, () => api<Options>("POST", "/register/start", {}));
    await enroll(start, dek);
}

export const revokePasskey = (keys: Keys, id: string) =>
    fresh(keys.userId, () => api<void>("POST", `/credentials/${id}/revoke`));

export async function renamePasskey(id: string, label: string): Promise<void> {
    const problem = tooLong(label, SIZE.name);
    if (problem) throw new Error(problem);
    await api<void>("POST", `/credentials/${id}/rename`, { label });
}

export const signOut = () => api<void>("POST", "/logout");
