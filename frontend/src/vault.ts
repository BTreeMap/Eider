import { api, ApiError, explain } from "./api.ts";
import * as idb from "./idb.ts";
import { clearRecent } from "./local.ts";
import { decode, encode } from "./lib/b64.ts";
import { itemAad, openItem, sealItem } from "./lib/crypto.ts";
import { CursorRejected, Mirror, volatile, type Page } from "./lib/sync.ts";
import { Folded, iv, overlong, parsePatch, type Account, type Alias, type Log, type Patch, type Row, type State, type Username } from "./lib/vault.ts";

export interface Keys {
    userId: string;
    dek: CryptoKey;
    kek: CryptoKey;
    wrappedDek: Uint8Array<ArrayBuffer>;
}

// New one per emit. Unchanged lists and items keep their objects.
export interface Snapshot {
    accounts: ReadonlyMap<Username, Account>; // in join order
    aliases: readonly Alias[]; // newest first
    counts: ReadonlyMap<Username, number>; // aliases per account
    known: boolean; // else server's rows never arrived
    pending: number;
    error: string | null;
}

const fetchPage = (cursor: string | null) =>
    api<Page>("GET", cursor ? `/items?cursor=${cursor}` : "/items").catch((e) => {
        throw e instanceof ApiError && e.status === 400 && e.code === "cursor" ? new CursorRejected() : e;
    });

// ms
const SOON = 2000;

const isOver = (e: unknown) => e instanceof ApiError && e.code === "unauthorized";

// View = server rows, then rows sent since sync began, then outbox.
// Rebuilt only when something shown changed (`stale`).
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
    private waking: Promise<void> | undefined;
    private isLocked = false;
    private saving = new Set<Promise<unknown>>();
    private listeners = new Set<() => void>();
    private snapshot: Snapshot = { ...this.state, known: false, pending: 0, error: null };
    private end!: (why: string) => void;
    // Server says that session has ended: then lock.
    readonly over = new Promise<string>((resolve) => (this.end = resolve));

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
        // Stored vault shows at once. None stored: wait, empty vault would lie.
        const synced = v.sync();
        v.flushing = synced.catch((e) => v.fail(e)); // one sync at a time per tab
        void v.flush();
        if (!v.mirror.isKnown)
            await synced.catch((e) => {
                if (!isOver(e)) return;
                void v.lock();
                throw e;
            });
        return v;
    }

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getSnapshot = () => this.snapshot;

    // Unsent edits stay. Commit under way runs first: IndexedDB orders transactions.
    forget(): Promise<void> {
        clearRecent();
        this.mirror.detach();
        return idb.replica(this.db).reset();
    }

    // Nothing readable stays. What was typed until now still goes out, if server answers soon: sign-out comes after.
    async lock(): Promise<void> {
        this.isLocked = true;
        this.listeners.clear();
        void this.forget();
        await Promise.allSettled(this.saving);
        const sent = this.flush().then(() => this.db.close());
        await Promise.race([sent, new Promise((late) => setTimeout(late, SOON))]);
    }

    // Rows sent before it began are in its result.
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

    // Changed fields only.
    save(patch: Patch): Promise<void> {
        const saved = this.put(patch).finally(() => this.saving.delete(saved));
        this.saving.add(saved);
        return saved;
    }

    private async put(patch: Patch): Promise<void> {
        const problem = overlong(patch);
        if (problem) throw new Error(problem);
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

    // User asks after a failure.
    retry(): Promise<void> {
        this.error = null;
        this.emit();
        return this.wake();
    }

    // Reads too: other device may have changed something. One waits at most, since tab that shows again says so twice.
    wake(): Promise<void> {
        this.waking ??= this.flushing = this.flushing
            .then(() => ((this.waking = undefined), this.drain(true)))
            .catch((e) => this.fail(e));
        return this.waking;
    }

    // In order. Row leaves outbox once server has it.
    private async drain(read = false) {
        const entries = await idb.outbox.entries(this.db);
        for (const [key, body] of this.outbox) if (!entries.has(key)) this.posted(key, body); // other tab sent it
        for (const [key, row] of entries) {
            await api<void>("POST", "/items", row);
            await idb.outbox.remove(this.db, key);
            this.posted(key, this.outbox.get(key) ?? null);
            this.error = null;
            this.emit();
        }
        if ((read || entries.size) && !this.isLocked) await this.sync();
    }

    // Sent comes before outbox in view: moving first save over changes nothing.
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

    // Decrypt in parallel, apply in order.
    private async absorb(rows: readonly Row[], at: number): Promise<Log> {
        const patches = await Promise.all(rows.map((r) => this.decrypt(r)));
        const changed = this.base.fold(rows.map((r, i) => [iv(r), patches[i]] as const), at);
        if (changed.accounts.size || changed.aliases.size) this.stale = true;
        return changed;
    }

    private fail(e: unknown) {
        if (this.isLocked) return;
        if (isOver(e)) this.end(explain(e));
        this.error = explain(e);
        this.emit();
    }

    private emit() {
        if (this.stale) this.state = this.base.view([...this.sent, ...this.outbox.values()]);
        this.stale = false;
        this.snapshot = { ...this.state, known: this.mirror.isKnown, pending: this.outbox.size, error: this.error };
        for (const l of this.listeners) l();
    }
}
