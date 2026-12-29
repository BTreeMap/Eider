import { answers, type Source } from "noiseless";
import { api, ApiError, explain } from "./api.ts";

export interface Passkey {
    id: string;
    label: string;
    created_ms: number;
    revoked_ms: number | null;
}

// Lock forgets them.
export const PASSKEYS: Source<Passkey[]> = {
    key: "passkeys",
    read: () =>
        api<Passkey[]>("GET", "/credentials").catch((e) => {
            throw new Error(explain(e), { cause: e });
        }),
};

// For every change of them. It may be made though no answer came: then list is read again, too.
export async function changing(work: Promise<void>): Promise<void> {
    await work.catch((e) => {
        if (e instanceof ApiError && e.isUnsure) answers.changed(PASSKEYS.key);
        throw e;
    });
    await answers.again(PASSKEYS);
}
