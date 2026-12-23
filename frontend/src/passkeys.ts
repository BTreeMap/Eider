import type { Source } from "#kit/answers.ts";
import { api, explain } from "./api.ts";

export interface Passkey {
    id: string;
    label: string;
    created_ms: number;
    revoked_ms: number | null;
}

// Passkeys of unlocked user. Lock forgets them.
export const PASSKEYS: Source<Passkey[]> = {
    key: "passkeys",
    read: () =>
        api<Passkey[]>("GET", "/credentials").catch((e) => {
            throw new Error(explain(e), { cause: e });
        }),
};
