import { api, ApiError, explain } from "./api.ts";
import * as idb from "./idb.ts";
import { clearRecent } from "./local.ts";
import { decode, encode } from "./lib/b64.ts";
import { itemAad, openItem, sealItem } from "./lib/crypto.ts";
import { CursorRejected, Mirror, volatile, type Page } from "./lib/sync.ts";
import { Folded, iv, parsePatch, type Account, type Alias, type Log, type Patch, type Row, type State, type Username } from "./lib/vault.ts";

export interface Keys {
    userId: string;
    dek: CryptoKey;
    kek: CryptoKey;
    wrappedDek: Uint8Array<ArrayBuffer>;
}

// What the screens read. Each emit makes a new snapshot; lists and items that did not change keep their objects.
export interface Snapshot {
    accounts: ReadonlyMap<Username, Account>; // as they joined
    aliases: readonly Alias[]; // newest first
    counts: ReadonlyMap<Username, number>; // aliases per account
    pending: number;
    error: string | null;
}

const fetchPage = (cursor: string | null) =>
    api<Page>("GET", cursor ? `/items?cursor=${cursor}` : "/items").catch((e) => {
        throw e instanceof ApiError && e.status === 400 && e.code === "cursor" ? new CursorRejected() : e;
    });

// What the user sees: the server rows folded in order, then rows posted since the last sync began, then the outbox.
// With keep on, the fold is stored on this device; off, it lives in memory and each open downloads the vault.
// The view is rebuilt only when something it shows changed (stale); posting a save or a failed request does not.
export class Vault {
    readonly keys: Keys;
    private readonly db: IDBDatabase;
    private readonly mirror: Mirror<Log, Log>;
    private readonly base = new Folded();
    private sent: (Patch | null)[] = [];
    private outbox = new Map<number, Patch | null>();
    private stale = true;
    private state: State = this.base.view();
    private error: string | null = null;
    private flushing: Promise<void> = Promise.resolve();
    private listeners = new Set<() => void>();
    private snapshot: Snapshot = { ...this.state, pending: 0, error: null };
    // Sync started by opening. Fails only if session is over: then lock.
    opened: Promise<void> = Promise.resolve();

    private constructor(keys: Keys, db: IDBDatabase, keep: boolean) {
        this.keys = keys;
        this.db = db;
        this.mirror = new Mirror(keep ? idb.replica(db) : volatile(), {
            replace: (state) => {
                this.base.replace(state);
                this.stale = true;
            },
            fold: (rows, at) => this.absorb(rows, at),
        });
    }

    static async open(keys: Keys, keep: boolean): Promise<Vault> {
        void idb.tidy(keys.userId);
        clearRecent(keys.userId);
        const db = await idb.open(keys.userId);
        if (!keep) await idb.replica(db).reset();
        const v = new Vault(keys, db, keep);
        await v.mirror.load();
        const entries = await idb.outbox.entries(db);
        const bodies = await Promise.all([...entries.values()].map((row) => v.decrypt(row)));
        [...entries.keys()].forEach((key, i) => v.outbox.set(key, bodies[i]));
        v.stale = true;
        v.emit();
        // Stored vault shows while server is asked, as offline. None stored: nothing to show yet.
        v.opened = v.catchUp();
        v.flushing = v.opened; // save meanwhile waits: one sync at a time per tab
        if (!v.mirror.isKnown) await v.opened;
        return v;
    }

    private async catchUp(): Promise<void> {
        try {
            await this.sync();
        } catch (e) {
            if (e instanceof ApiError && e.code === "unauthorized") {
                this.lock();
                throw e;
            }
            this.fail(e);
        }
        void this.flush();
    }

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getSnapshot = () => this.snapshot;

    // The device stops keeping a copy: the stored fold and the Recent list are deleted, and sync goes on in
    // memory. Unsent edits stay. A commit already under way runs first: IndexedDB orders the two transactions.
    forget(): Promise<void> {
        clearRecent();
        this.mirror.detach();
        return idb.replica(this.db).reset();
    }

    lock() {
        void this.forget();
        this.db.close();
        this.listeners.clear();
    }

    // Rows posted before this sync began are in its result, so they leave the overlay.
    async sync(): Promise<void> {
        const sent = this.sent.length;
        await this.mirror.sync(fetchPage);
        if (sent) {
            this.sent.splice(0, sent);
            this.stale = true;
        }
        this.error = null;
        this.emit();
    }

    // A save sends only the fields it changes.
    async save(patch: Patch): Promise<void> {
        const ct = await sealItem(this.keys.dek, itemAad(this.keys.userId), JSON.stringify(patch));
        const key = await idb.outbox.add(this.db, { ciphertext: encode(ct) });
        this.outbox.set(key, patch);
        this.stale = true;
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
        for (const [key, body] of this.outbox) if (!entries.has(key)) this.posted(key, body); // another tab sent it
        for (const [key, row] of entries) {
            await api<void>("POST", "/items", row);
            await idb.outbox.remove(this.db, key);
            this.posted(key, this.outbox.get(key) ?? null);
            this.error = null;
            this.emit();
        }
        if (entries.size) await this.sync();
    }

    // The overlay applies sent, then the outbox: moving the outbox's first save to the end of sent changes nothing.
    private posted(key: number, patch: Patch | null) {
        if (this.outbox.keys().next().value !== key) this.stale = true;
        this.outbox.delete(key);
        this.sent.push(patch);
    }

    private async decrypt(row: Row): Promise<Patch | null> {
        try {
            return parsePatch(await openItem(this.keys.dek, itemAad(this.keys.userId), decode(row.ciphertext)));
        } catch {
            return null;
        }
    }

    // Decrypts in parallel, applies in server order.
    private async absorb(rows: readonly Row[], at: number): Promise<Log> {
        const patches = await Promise.all(rows.map((r) => this.decrypt(r)));
        const changed = this.base.fold(rows.map((r, i) => [iv(r), patches[i]] as const), at);
        if (changed.accounts.size || changed.aliases.size) this.stale = true;
        return changed;
    }

    private fail(e: unknown) {
        this.error = explain(e);
        this.emit();
    }

    private emit() {
        if (this.stale) this.state = this.base.view([...this.sent, ...this.outbox.values()]);
        this.stale = false;
        this.snapshot = { ...this.state, pending: this.outbox.size, error: this.error };
        for (const l of this.listeners) l();
    }
}
