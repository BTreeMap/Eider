export interface Account {
    type: "account";
    username: string;
    token: string;
    email: string;
    label: string;
    archived: boolean;
}

export interface Alias {
    type: "alias";
    address: string;
    account: string;
    created: number;
    label: string;
    notes: string;
    active: boolean | null;
    checked: number | null;
}

export type Body = Account | Alias;

export interface Entry<T extends Body = Body> {
    id: string;
    version: number;
    body: T;
}

export interface Row {
    seq: number;
    item_id: string;
    version: number;
    ciphertext: string;
}

// Highest version per item wins; versions that fail to decrypt never reach here.
export function fold(entries: Iterable<Entry>): Map<string, Entry> {
    const out = new Map<string, Entry>();
    for (const e of entries) {
        const cur = out.get(e.id);
        if (!cur || e.version > cur.version) out.set(e.id, e);
    }
    return out;
}

const FIXED: Record<Body["type"], readonly string[]> = {
    account: ["type"],
    alias: ["type", "address", "account", "created"],
};

export function keepsFixedFields(prev: Body, next: Body): boolean {
    const p = prev as unknown as Record<string, unknown>;
    const n = next as unknown as Record<string, unknown>;
    return FIXED[prev.type].every((k) => p[k] === n[k]);
}

export function parseBody(json: string): Body | null {
    try {
        const v = JSON.parse(json) as Body;
        return v.type === "account" || v.type === "alias" ? v : null;
    } catch {
        return null;
    }
}

export function matches(alias: Alias, account: Account | undefined, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [alias.address, alias.label, alias.notes, account?.label ?? "", account?.username ?? ""].some((f) =>
        f.toLowerCase().includes(q),
    );
}

export function duckAddress(local: string): string {
    return local.endsWith("@duck.com") ? local : `${local}@duck.com`;
}
