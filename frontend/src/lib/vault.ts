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
    label: string; // shown as Notes: the user's own reminder, e.g. which device uses this account; only on its card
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

// The longest value the UI saves in each free-text field, in UTF-16 code units, as maxLength counts them. Site and
// an account's notes are both a label.
export const MAX = { label: 256, notes: 4096 } as const;

// One row: an item named by its identity, and only the fields this save changes. Also the wire format.
export type Patch = { account: Username; set: Partial<AccountFields> } | { alias: Address; set: Partial<AliasFields> };

// active is DuckDuckGo's last answer: null when the alias is not on this account.
export const statusText = (active: boolean | null) => (active === null ? "Not on account" : active ? "Active" : "Deactivated");

// Server order; the newest row for a field is its current value.
export interface Row {
    ciphertext: string;
}

// The first 16 base64url characters of a row are its random 96-bit IV, unique to one save.
export const iv = (row: Row) => row.ciphertext.slice(0, 16);

// An item's fields after every row so far, the IVs of those rows, and the server position of its first row.
// A change replaces the entry, so an unchanged item keeps its entry object; only ivs, one set per item, grows in
// place. Pending saves have no position; they only ever reach the overlay.
export interface Entry<F> {
    fields: Partial<F>;
    ivs: Set<string>;
    first?: number;
}

// A server row's IV, and its position in server order.
export interface Origin {
    iv: string;
    at: number;
}

// Every item, complete or not. Maps iterate in the order items joined: by the position of their first row.
export interface Log {
    accounts: Map<Username, Entry<AccountFields>>;
    aliases: Map<Address, Entry<AliasFields>>;
}

export const emptyLog = (): Log => ({ accounts: new Map(), aliases: new Map() });

// Each field takes its latest value, except an alias's account and creation time, which keep their first.
// A row whose IV the item already holds is the same save posted again (two tabs, a retry, a replay) and
// changes nothing. Pending saves have no origin, and apply over `under` without changing it. Returns whether
// the item changed. O(1) per row.
export function apply(log: Log, p: Patch, from?: Origin, under?: Log): boolean {
    if ("account" in p) return put(log.accounts, p.account, p.set, from, under?.accounts);
    const prev = (log.aliases.get(p.alias) ?? under?.aliases.get(p.alias))?.fields;
    const set = { ...p.set };
    if (prev?.account !== undefined) set.account = prev.account;
    if (prev?.created !== undefined) set.created = prev.created;
    return put(log.aliases, p.alias, set, from, under?.aliases);
}

// Map.set keeps an existing key's place, so an edit never moves an item.
function put<K, F>(items: Map<K, Entry<F>>, id: K, set: Partial<F>, from?: Origin, under?: Map<K, Entry<F>>): boolean {
    const prev = items.get(id) ?? under?.get(id);
    if (from && prev?.ivs.has(from.iv)) return false;
    const ivs = prev?.ivs ?? new Set<string>();
    if (from) ivs.add(from.iv);
    items.set(id, { fields: { ...prev?.fields, ...set }, ivs, first: prev?.first ?? from?.at });
    return true;
}

// Applies rows in server order, the first at position `at`; returns the entries they changed.
export function fold(log: Log, rows: readonly (readonly [string, Patch | null])[], at: number): Log {
    const changed = emptyLog();
    for (const [i, [iv, p]] of rows.entries()) {
        if (!p || !apply(log, p, { iv, at: at + i })) continue;
        if ("account" in p) changed.accounts.set(p.account, log.accounts.get(p.account)!);
        else changed.aliases.set(p.alias, log.aliases.get(p.alias)!);
    }
    return changed;
}

// In display order. counts holds each account's number of aliases.
export interface State {
    accounts: Map<Username, Account>; // as they joined
    aliases: Alias[]; // newest first
    counts: Map<Username, number>;
}

// An item appears once it is complete: an account needs a token, an alias its account and creation time.
const account = (username: Username, f: Partial<AccountFields>): Account | null =>
    f.token === undefined ? null : { username, token: f.token, email: f.email ?? "", label: f.label ?? "", archived: f.archived ?? false };

const alias = (address: Address, f: Partial<AliasFields>): Alias | null =>
    f.account === undefined || f.created === undefined
        ? null
        : { address, account: f.account, created: f.created, label: f.label ?? "", notes: f.notes ?? "", active: f.active ?? null, archived: f.archived ?? false };

const bump = <K,>(counts: Map<K, number>, key: K) => counts.set(key, (counts.get(key) ?? 0) + 1);

// One kind's complete items, in the order of their first server row, kept in step with the fold. An item an
// honest client saves is complete in its first row, so a new item joins at the end and a changed one is replaced
// where it stands, O(1) each. An item that completes after later ones joined rebuilds the shelf, O(items). Each
// display object is made once per entry, so an unchanged item keeps its object, rebuilds included.
class Shelf<K, F, V> {
    readonly items: V[] = [];
    readonly counts = new Map<Username, number>();
    private readonly at = new Map<K, number>();
    private readonly made = new WeakMap<Entry<F>, V>();
    private last = -Infinity;
    private readonly entries: Map<K, Entry<F>>;
    private readonly show: (id: K, fields: Partial<F>) => V | null;
    private readonly group?: (item: V) => Username;

    constructor(entries: Map<K, Entry<F>>, show: (id: K, fields: Partial<F>) => V | null, group?: (item: V) => Username) {
        this.entries = entries;
        this.show = show;
        this.group = group;
        this.rebuild();
    }

    index(id: K): number | undefined {
        return this.at.get(id);
    }

    get(id: K): V | undefined {
        const i = this.at.get(id);
        return i === undefined ? undefined : this.items[i];
    }

    update(ids: Iterable<K>): void {
        for (const id of ids) {
            const e = this.entries.get(id)!;
            const item = this.make(id, e);
            if (!item) continue;
            const i = this.at.get(id);
            if (i !== undefined) this.items[i] = item;
            else if (e.first! > this.last) this.join(id, item, e.first!);
            else return this.rebuild();
        }
    }

    private make(id: K, e: Entry<F>): V | null {
        const made = this.made.get(e);
        if (made) return made;
        const item = this.show(id, e.fields);
        if (item) this.made.set(e, item);
        return item;
    }

    private join(id: K, item: V, first: number) {
        this.at.set(id, this.items.push(item) - 1);
        this.last = first;
        if (this.group) bump(this.counts, this.group(item));
    }

    private rebuild() {
        this.items.length = 0;
        this.at.clear();
        this.counts.clear();
        this.last = -Infinity;
        for (const [id, e] of this.entries) {
            const item = this.make(id, e);
            if (item) this.join(id, item, e.first!);
        }
    }
}

// The fold of the server's rows and the lists the screens show, kept in step: folding k rows costs O(k), and an
// unchanged item keeps its display object, so the screens redraw only what changed.
export class Folded {
    private log = emptyLog();
    private accounts = new Shelf(this.log.accounts, account);
    private aliases = new Shelf(this.log.aliases, alias, (a) => a.account);

    constructor(log?: Log) {
        if (log) this.replace(log);
    }

    replace(log = emptyLog()): void {
        this.log = log;
        this.accounts = new Shelf(log.accounts, account);
        this.aliases = new Shelf(log.aliases, alias, (a) => a.account);
    }

    // Returns the entries the rows changed.
    fold(rows: readonly (readonly [string, Patch | null])[], at: number): Log {
        const changed = fold(this.log, rows, at);
        this.accounts.update(changed.accounts.keys());
        this.aliases.update(changed.aliases.keys());
        return changed;
    }

    // Local saves not yet seen through sync come after every server row, so they win until sync returns them. An
    // item new to the server shows after every server item (a new alias on top); a pending save that completes an
    // item the server holds shows it at its first row. O(pending) work plus one copy of the alias list.
    view(pending: Iterable<Patch | null> = []): State {
        const top = emptyLog();
        for (const p of pending) if (p) apply(top, p, undefined, this.log);
        // Accounts are few: list them in join order, with the shelf's objects where nothing is pending.
        const accounts = new Map<Username, Account>();
        const show = (username: Username, e: Entry<AccountFields> | undefined) => {
            const a = e ? account(username, e.fields) : this.accounts.get(username);
            if (a) accounts.set(username, a);
        };
        for (const username of this.log.accounts.keys()) show(username, top.accounts.get(username));
        for (const [username, e] of top.accounts) if (!this.log.accounts.has(username)) show(username, e);

        const counts = new Map(this.aliases.counts);
        const fresh: Alias[] = [];
        const late: [number, Alias][] = [];
        const edits = new Map<number, Alias>();
        for (const [address, e] of top.aliases) {
            const a = alias(address, e.fields);
            if (!a) continue;
            const i = this.aliases.index(address);
            if (i !== undefined) {
                edits.set(i, a);
                continue;
            }
            bump(counts, a.account);
            const first = this.log.aliases.get(address)?.first;
            if (first === undefined) fresh.push(a);
            else late.push([first, a]);
        }
        const items = this.aliases.items;
        let known: Alias[];
        if (!late.length) {
            known = items.toReversed();
            for (const [i, a] of edits) known[items.length - 1 - i] = a;
        } else {
            late.sort(([x], [y]) => x - y);
            known = [];
            let j = 0;
            items.forEach((item, i) => {
                const first = this.log.aliases.get(item.address)!.first!;
                while (j < late.length && late[j][0] < first) known.push(late[j++][1]);
                known.push(edits.get(i) ?? item);
            });
            while (j < late.length) known.push(late[j++][1]);
            known.reverse();
        }
        return { accounts, aliases: fresh.length ? fresh.reverse().concat(known) : known, counts };
    }
}

// The view of a log and pending saves, built from scratch.
export const view = (log: Log, pending: Iterable<Patch | null> = []): State => new Folded(log).view(pending);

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
const FIELDS: { account: Record<keyof AccountFields, (v: unknown) => boolean>; alias: Record<keyof AliasFields, (v: unknown) => boolean> } = {
    account: { token: str, email: str, label: str, archived: bool },
    alias: {
        account: (v) => str(v) && username(v as string) === v,
        created: (v) => Number.isFinite(v),
        label: str,
        notes: str,
        active: (v) => v === null || bool(v),
        archived: bool,
    },
};

// Names every known field. A fold keeps only these, so a client that knows a different set rebuilds it.
export const SCHEMA = Object.entries(FIELDS)
    .map(([kind, fields]) => `${kind}:${Object.keys(fields).join(",")}`)
    .join(";");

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

// What search looks in, lowercased once per alias object. The query is one line, so no match spans two fields.
const haystacks = new WeakMap<Alias, string>();
const haystack = (a: Alias) => {
    let h = haystacks.get(a);
    if (h === undefined) haystacks.set(a, (h = `${a.address}\n${a.account}\n${a.label.toLowerCase()}\n${a.notes.toLowerCase()}`));
    return h;
};

// Substring search over address, account, site and notes, ignoring case. Every hit of a query is a hit of each
// query it contains, so while the user types on, a query holding the last one searches only the last hits.
export function searcher(): (aliases: readonly Alias[], query: string) => readonly Alias[] {
    let last: { aliases: readonly Alias[]; q: string; hits: readonly Alias[] } | null = null;
    return (aliases, query) => {
        const q = query.trim().toLowerCase();
        if (!q) return aliases;
        const pool = last && last.aliases === aliases && q.includes(last.q) ? last.hits : aliases;
        const hits = pool.filter((a) => haystack(a).includes(q));
        last = { aliases, q, hits };
        return hits;
    };
}
