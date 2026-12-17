import { api } from "./api.ts";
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

export async function signIn(): Promise<Keys> {
    const start = await api<Options>("POST", "/login/start", {});
    const { credential, prf } = await passkey.get(start.options);
    const done = await api<{ user_id: string; wrapped_dek: string }>("POST", "/login/finish", {
        ceremony: start.ceremony,
        credential,
    });
    const kek = await kekFromPrf(prf);
    const wrappedDek = decode(done.wrapped_dek);
    return { userId: done.user_id, kek, wrappedDek, dek: await unwrapDek(wrappedDek, kek) };
}

async function enroll(start: Options, dek: CryptoKey): Promise<Keys> {
    const { credential, prf } = await passkey.create(start.options);
    const kek = await kekFromPrf(prf);
    const wrappedDek = await wrapDek(dek, kek);
    const done = await api<{ user_id: string }>("POST", "/register/finish", {
        ceremony: start.ceremony,
        credential,
        label: deviceLabel(),
        wrapped_dek: encode(wrappedDek),
    });
    return { userId: done.user_id, kek, wrappedDek, dek: await unwrapDek(wrappedDek, kek) };
}

export async function register(invite: string): Promise<Keys> {
    const start = await api<Options>("POST", "/register/start", { invite: invite.trim() });
    return enroll(start, await newDek());
}

// A fresh assertion from one of this vault's passkeys; the session cookie alone cannot change passkeys.
async function confirm(): Promise<string> {
    const start = await api<Options>("POST", "/confirm/start", {});
    const { credential } = await passkey.get(start.options);
    const done = await api<{ step_up: string }>("POST", "/confirm/finish", { ceremony: start.ceremony, credential });
    return done.step_up;
}

export async function addPasskey(keys: Keys): Promise<void> {
    const dek = await unwrapDek(keys.wrappedDek, keys.kek, true);
    const start = await api<Options>("POST", "/register/start", { step_up: await confirm() });
    await enroll(start, dek);
}

export async function revokePasskey(id: string): Promise<void> {
    await api<void>("POST", `/credentials/${id}/revoke`, { step_up: await confirm() });
}

export const signOut = () => api<void>("POST", "/logout");
