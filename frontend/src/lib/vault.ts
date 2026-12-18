declare const brand: unique symbol;
// A Duck account's username, without @duck.com. Identifies an account.
export type Username = string & { readonly [brand]: "Username" };
// A full alias address ending in @duck.com. Identifies an alias.
export type Address = string & { readonly [brand]: "Address" };

const LOCAL = /^[a-z0-9-]{1,64}$/;
const USERNAME = /^[a-z0-9]{1,64}$/;

const localPart = (raw: string) => raw.trim().toLowerCase().replace(/@duck\.com$/, "");

export function username(raw: string): Username | null {
    const s = localPart(raw);
    return USERNAME.test(s) ? (s as Username) : null;
}

export function address(raw: string): Address | null {
    const s = localPart(raw);
    return LOCAL.test(s) ? (`${s}@duck.com` as Address) : null;
}

export interface Account {
    type: "account";
    username: Username;
    token: string;
    email: string;
    label: string;
    archived: boolean;
}

export interface Alias {
    type: "alias";
    address: Address;
    account: Username;
    created: number;
    label: string;
    notes: string;
    active: boolean | null;
}

export type Body = Account | Alias;

// active is DuckDuckGo's last answer: null when the alias is not on this account.
export const statusText = (active: boolean | null) => (active === null ? "Not on account" : active ? "Active" : "Deactivated");

// Server order; the newest row for an identity is its current value.
export interface Row {
    ciphertext: string;
}

// The first 16 base64url characters are the item's random 96-bit IV, unique to one save.
// A row whose IV was seen before is the same save posted again (two tabs, a retry, a replay):
// it takes effect only where it first arrived. Marks the rows it returns as seen.
export function firstArrivals(rows: readonly Row[], seen: Set<string>): Row[] {
    return rows.filter((r) => {
        const iv = r.ciphertext.slice(0, 16);
        if (seen.has(iv)) return false;
        seen.add(iv);
        return true;
    });
}

export interface State {
    accounts: Map<Username, Account>;
    aliases: Map<Address, Alias>;
}

export const emptyState = (): State => ({ accounts: new Map(), aliases: new Map() });

// Rows are applied oldest first, so a later row for the same identity replaces the earlier one.
export function apply(state: State, body: Body): void {
    if (body.type === "account") state.accounts.set(body.username, body);
    else state.aliases.set(body.address, body);
}

// Local edits not yet seen through sync come after every server row, so they win until sync returns them.
export function overlay(base: State, pending: Iterable<Body | null>): State {
    const state = { accounts: new Map(base.accounts), aliases: new Map(base.aliases) };
    for (const body of pending) if (body) apply(state, body);
    return state;
}

// An alias's address is its identity; the account that made it and when cannot change either.
export function keepsIdentity(prev: Alias, next: Alias): boolean {
    return prev.account === next.account && prev.created === next.created;
}

// Signing in to a known account refreshes its credentials and keeps the user's label and archive flag.
export function signedIn(prev: Account | undefined, fresh: Pick<Account, "username" | "token" | "email">): Account {
    return { type: "account", label: prev?.label ?? fresh.username, archived: prev?.archived ?? false, ...fresh };
}

const str = (v: unknown): v is string => typeof v === "string";

// Accepts only a well-formed body, rebuilt field by field; anything else is skipped like an unreadable row.
export function parseBody(json: string): Body | null {
    let v: Record<string, unknown>;
    try {
        v = JSON.parse(json);
    } catch {
        return null;
    }
    if (v === null || typeof v !== "object") return null;
    if (v.type === "account") {
        const u = str(v.username) ? username(v.username) : null;
        if (!u || u !== v.username || !str(v.token) || !str(v.email) || !str(v.label) || typeof v.archived !== "boolean") return null;
        return { type: "account", username: u, token: v.token, email: v.email, label: v.label, archived: v.archived };
    }
    if (v.type === "alias") {
        const addr = str(v.address) ? address(v.address) : null;
        const acct = str(v.account) ? username(v.account) : null;
        const active = v.active === null || typeof v.active === "boolean";
        if (!addr || !acct || addr !== v.address || acct !== v.account || !Number.isFinite(v.created) || !str(v.label) || !str(v.notes) || !active) return null;
        return {
            type: "alias",
            address: addr,
            account: acct,
            created: v.created as number,
            label: v.label,
            notes: v.notes,
            active: v.active as boolean | null,
        };
    }
    return null;
}

export function matches(alias: Alias, account: Account | undefined, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [alias.address, alias.label, alias.notes, account?.label ?? "", account?.username ?? ""].some((f) =>
        f.toLowerCase().includes(q),
    );
}
