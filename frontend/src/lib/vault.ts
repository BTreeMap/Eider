declare const brand: unique symbol;
// A Duck account's username, without @duck.com. Identifies an account.
export type Username = string & { readonly [brand]: "Username" };
// A full alias address ending in @duck.com. Identifies an alias.
export type Address = string & { readonly [brand]: "Address" };

const LOCAL = /^[a-z0-9-]{1,64}$/;
// A Duck username may hold "_", the rule in DuckDuckGo's browser extension; a generated alias holds "-".
const USERNAME = /^[a-z0-9_]{1,64}$/;

const localPart = (raw: string) => raw.trim().toLowerCase().replace(/@duck\.com$/, "");

export function username(raw: string): Username | null {
    const s = localPart(raw);
    return USERNAME.test(s) ? (s as Username) : null;
}

export function address(raw: string): Address | null {
    const s = localPart(raw);
    return LOCAL.test(s) ? (`${s}@duck.com` as Address) : null;
}

// What the UI shows: an item's fields after every row so far.
export interface Account {
    username: Username;
    token: string;
    email: string;
    notes: string; // the user's own reminder, e.g. which device uses this account; shown only on its card
    archived: boolean;
}

export interface Alias {
    address: Address;
    account: Username;
    created: number;
    label: string;
    notes: string;
    active: boolean | null;
    archived: boolean;
}

type AccountFields = Omit<Account, "username">;
type AliasFields = Omit<Alias, "address">;

// One row: an item named by its identity, and only the fields this save changes. Also the wire format.
export type Patch = { account: Username; set: Partial<AccountFields> } | { alias: Address; set: Partial<AliasFields> };

// active is DuckDuckGo's last answer: null when the alias is not on this account.
export const statusText = (active: boolean | null) => (active === null ? "Not on account" : active ? "Active" : "Deactivated");

// Server order; the newest row for a field is its current value.
export interface Row {
    ciphertext: string;
}

// The first 16 base64url characters are the row's random 96-bit IV, unique to one save.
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

// Every field each item has been given so far, complete or not.
export interface Log {
    accounts: Map<Username, Partial<AccountFields>>;
    aliases: Map<Address, Partial<AliasFields>>;
}

export const emptyLog = (): Log => ({ accounts: new Map(), aliases: new Map() });

// Each field takes its latest value, except an alias's account and creation time, which keep their first.
export function apply(log: Log, p: Patch): void {
    if ("account" in p) {
        log.accounts.set(p.account, { ...log.accounts.get(p.account), ...p.set });
        return;
    }
    const prev = log.aliases.get(p.alias);
    const next = { ...prev, ...p.set };
    if (prev?.account !== undefined) next.account = prev.account;
    if (prev?.created !== undefined) next.created = prev.created;
    log.aliases.set(p.alias, next);
}

// Local saves not yet seen through sync come after every server row, so they win until sync returns them.
export function overlay(base: Log, pending: Iterable<Patch | null>): Log {
    const log = { accounts: new Map(base.accounts), aliases: new Map(base.aliases) };
    for (const p of pending) if (p) apply(log, p);
    return log;
}

export interface State {
    accounts: Map<Username, Account>;
    aliases: Map<Address, Alias>;
}

// An item appears once it is complete: an account needs a token, an alias its account and creation time.
export function view(log: Log): State {
    const accounts = new Map<Username, Account>();
    for (const [username, f] of log.accounts)
        if (f.token !== undefined) accounts.set(username, { username, token: f.token, email: f.email ?? "", notes: f.notes ?? "", archived: f.archived ?? false });
    const aliases = new Map<Address, Alias>();
    for (const [address, f] of log.aliases)
        if (f.account !== undefined && f.created !== undefined)
            aliases.set(address, { address, account: f.account, created: f.created, label: f.label ?? "", notes: f.notes ?? "", active: f.active ?? null, archived: f.archived ?? false });
    return { accounts, aliases };
}

// Signing in sends fresh credentials only, so a known account keeps everything else.
export function signIn(fresh: Pick<Account, "username" | "token" | "email">): Patch {
    const set: Partial<AccountFields> = { token: fresh.token };
    if (fresh.email) set.email = fresh.email;
    return { account: fresh.username, set };
}

const str = (v: unknown) => typeof v === "string";
const bool = (v: unknown) => typeof v === "boolean";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// Known fields and their checks. Fields are only ever added, never retyped, so unknown ones are ignored.
// Retired names, never reused: account "label" (stored rows still carry old display names; it is ignored).
const FIELDS: { account: Record<keyof AccountFields, (v: unknown) => boolean>; alias: Record<keyof AliasFields, (v: unknown) => boolean> } = {
    account: { token: str, email: str, notes: str, archived: bool },
    alias: {
        account: (v) => str(v) && username(v as string) === v,
        created: (v) => Number.isFinite(v),
        label: str,
        notes: str,
        active: (v) => v === null || bool(v),
        archived: bool,
    },
};

// Accepts a row only if it names one well-formed item and every known field is well typed; otherwise skips it whole.
export function parsePatch(json: string): Patch | null {
    let v: unknown;
    try {
        v = JSON.parse(json);
    } catch {
        return null;
    }
    if (!isObject(v) || !isObject(v.set)) return null;
    const kinds = (["account", "alias"] as const).filter((k) => k in v);
    if (kinds.length !== 1) return null;
    const kind = kinds[0];
    const raw = v[kind];
    const id = !str(raw) ? null : kind === "account" ? username(raw as string) : address(raw as string);
    if (!id || id !== raw) return null;
    const set: Record<string, unknown> = {};
    for (const [field, valid] of Object.entries(FIELDS[kind]))
        if (field in v.set) {
            if (!valid(v.set[field])) return null;
            set[field] = v.set[field];
        }
    return kind === "account" ? { account: id as Username, set } : { alias: id as Address, set };
}

export function matches(alias: Alias, account: Account | undefined, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [alias.address, alias.label, alias.notes, account?.username ?? ""].some((f) => f.toLowerCase().includes(q));
}
