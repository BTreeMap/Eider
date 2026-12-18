import { api, ApiError, explain } from "./api.ts";
import * as idb from "./idb.ts";
import { decode, encode } from "./lib/b64.ts";
import { itemAad, openItem, sealItem } from "./lib/crypto.ts";
import { CursorRejected, Mirror, type Page } from "./lib/sync.ts";
import { apply, emptyState, firstArrivals, keepsIdentity, overlay, parseBody, type Account, type Alias, type Body, type Row, type Username } from "./lib/vault.ts";

export interface Keys {
    userId: string;
    dek: CryptoKey;
    kek: CryptoKey;
    wrappedDek: Uint8Array<ArrayBuffer>;
}

export interface Snapshot {
    accounts: ReadonlyMap<Username, Account>;
    aliases: readonly Alias[]; // newest first
    pending: number;
    error: string | null;
}

const fetchPage = (cursor: string | null) =>
    api<Page>("GET", cursor ? `/items?cursor=${cursor}` : "/items").catch((e) => {
        throw e instanceof ApiError && e.status === 400 && e.code === "cursor" ? new CursorRejected() : e;
    });

// What the user sees: the server rows in order, then rows posted since the last sync began, then the outbox.
export class Vault {
    readonly keys: Keys;
    private readonly db: IDBDatabase;
    private readonly mirror: Mirror;
    private base = emptyState();
    private seen = new Set<string>();
    private sent: (Body | null)[] = [];
    private outbox = new Map<number, Body | null>();
    private view = emptyState();
    private error: string | null = null;
    private flushing: Promise<void> = Promise.resolve();
    private listeners = new Set<() => void>();
    private snapshot: Snapshot = { accounts: new Map(), aliases: [], pending: 0, error: null };

    private constructor(keys: Keys, db: IDBDatabase) {
        this.keys = keys;
        this.db = db;
        this.mirror = new Mirror(idb.replica(db), {
            replace: (rows) => {
                this.base = emptyState();
                this.seen = new Set();
                return this.absorb(rows);
            },
            extend: (rows) => this.absorb(rows),
        });
    }

    static async open(keys: Keys): Promise<Vault> {
        const v = new Vault(keys, await idb.open(`eider-${keys.userId}`));
        await v.mirror.load();
        const entries = await idb.outbox.entries(v.db);
        const bodies = await Promise.all(entries.map(([, row]) => v.decrypt(row)));
        entries.forEach(([key], i) => v.outbox.set(key, bodies[i]));
        v.emit();
        await v.sync().catch((e) => v.fail(e));
        void v.flush();
        return v;
    }

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getSnapshot = () => this.snapshot;

    lock() {
        this.db.close();
        this.listeners.clear();
    }

    // Rows posted before this sync began are in its result, so they leave the overlay.
    async sync(): Promise<void> {
        const sent = this.sent.length;
        await this.mirror.sync(fetchPage);
        this.sent.splice(0, sent);
        this.error = null;
        this.emit();
    }

    async save(body: Body): Promise<void> {
        const prev = body.type === "alias" ? this.view.aliases.get(body.address) : undefined;
        if (prev && body.type === "alias" && !keepsIdentity(prev, body)) throw new Error("An alias keeps its account and creation time.");
        const ct = await sealItem(this.keys.dek, itemAad(this.keys.userId), JSON.stringify(body));
        const key = await idb.outbox.add(this.db, { ciphertext: encode(ct) });
        this.outbox.set(key, body);
        this.emit();
        void this.flush();
    }

    flush(): Promise<void> {
        this.flushing = this.flushing.then(() => this.drain()).catch((e) => this.fail(e));
        return this.flushing;
    }

    // Posts the outbox in order and removes each row only after the server has it.
    private async drain() {
        const entries = await idb.outbox.entries(this.db);
        const queued = new Set(entries.map(([key]) => key));
        for (const [key, body] of this.outbox) if (!queued.has(key)) this.posted(key, body); // another tab sent it
        for (const [key, row] of entries) {
            await api<void>("POST", "/items", row);
            await idb.outbox.remove(this.db, key);
            this.posted(key, this.outbox.get(key) ?? null);
            this.error = null;
            this.emit();
        }
        if (entries.length) await this.sync();
    }

    private posted(key: number, body: Body | null) {
        this.outbox.delete(key);
        this.sent.push(body);
    }

    private async decrypt(row: Row): Promise<Body | null> {
        try {
            return parseBody(await openItem(this.keys.dek, itemAad(this.keys.userId), decode(row.ciphertext)));
        } catch {
            return null;
        }
    }

    // Decrypts in parallel, applies in order.
    private async absorb(rows: readonly Row[]) {
        const fresh = firstArrivals(rows, this.seen);
        for (const body of await Promise.all(fresh.map((r) => this.decrypt(r)))) if (body) apply(this.base, body);
    }

    private fail(e: unknown) {
        this.error = explain(e);
        this.emit();
    }

    private emit() {
        this.view = overlay(this.base, [...this.sent, ...this.outbox.values()]);
        this.snapshot = {
            accounts: this.view.accounts,
            aliases: [...this.view.aliases.values()].sort((a, b) => b.created - a.created),
            pending: this.outbox.size,
            error: this.error,
        };
        for (const l of this.listeners) l();
    }
}
