import { api, explain } from "./api.ts";
import * as idb from "./idb.ts";
import { decode, encode } from "./lib/b64.ts";
import { itemAad, openItem, sealItem } from "./lib/crypto.ts";
import { apply, emptyState, keepsIdentity, parseBody, type Account, type Alias, type Body, type Row, type Username } from "./lib/vault.ts";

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

interface Page {
    items: Row[];
    cursor: string;
    total?: number; // present only on the last page
}

export class Vault {
    readonly keys: Keys;
    private readonly db: IDBDatabase;
    private state = emptyState();
    private pending = 0;
    private error: string | null = null;
    private flushing: Promise<void> = Promise.resolve();
    private listeners = new Set<() => void>();
    private snapshot: Snapshot = { accounts: new Map(), aliases: [], pending: 0, error: null };

    private constructor(keys: Keys, db: IDBDatabase) {
        this.keys = keys;
        this.db = db;
    }

    static async open(keys: Keys): Promise<Vault> {
        const v = new Vault(keys, await idb.open(`eider-${keys.userId}`));
        await v.absorb(await idb.all<Row>(v.db, "rows"));
        await v.absorb(await idb.all<Row>(v.db, "outbox"));
        v.pending = await idb.count(v.db, "outbox");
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

    async sync(): Promise<void> {
        for (let attempt = 0; attempt < 2; attempt++) {
            let cursor = await idb.get<string>(this.db, "meta", "cursor");
            for (;;) {
                const page = await api<Page>("GET", cursor ? `/items?cursor=${cursor}` : "/items");
                for (const row of page.items) await idb.put(this.db, "rows", row);
                await this.absorb(page.items);
                cursor = page.cursor;
                await idb.put(this.db, "meta", cursor, "cursor");
                if (page.total === undefined) continue;
                if (page.total === (await idb.count(this.db, "rows"))) {
                    this.error = null;
                    return this.emit();
                }
                break;
            }
            await idb.clear(this.db, "rows");
            await idb.clear(this.db, "meta");
        }
        throw new Error("Sync did not converge; the server and this device disagree.");
    }

    async save(body: Body): Promise<void> {
        const prev = body.type === "alias" ? this.state.aliases.get(body.address) : undefined;
        if (prev && body.type === "alias" && !keepsIdentity(prev, body)) throw new Error("An alias keeps its account and creation time.");
        const ct = await sealItem(this.keys.dek, itemAad(this.keys.userId), JSON.stringify(body));
        const row: Row = { ciphertext: encode(ct) };
        await idb.put(this.db, "outbox", row);
        apply(this.state, body);
        this.pending++;
        this.emit();
        void this.flush();
    }

    flush(): Promise<void> {
        this.flushing = this.flushing.then(() => this.drain()).catch((e) => this.fail(e));
        return this.flushing;
    }

    // Posts the outbox in order; the rows come back through sync, which keeps local order equal to server order.
    private async drain() {
        const keys = await idb.keys(this.db, "outbox");
        const rows = await idb.all<Row>(this.db, "outbox");
        for (const [i, row] of rows.entries()) {
            await api<void>("POST", "/items", row);
            await idb.del(this.db, "outbox", keys[i]);
            this.pending--;
            this.error = null;
            this.emit();
        }
        if (rows.length) await this.sync();
    }

    private async decrypt(row: Row): Promise<Body | null> {
        try {
            return parseBody(await openItem(this.keys.dek, itemAad(this.keys.userId), decode(row.ciphertext)));
        } catch {
            return null;
        }
    }

    // Decrypts in parallel, applies in order.
    private async absorb(rows: Row[]) {
        for (const body of await Promise.all(rows.map((r) => this.decrypt(r)))) if (body) apply(this.state, body);
    }

    private fail(e: unknown) {
        this.error = explain(e);
        this.emit();
    }

    private emit() {
        this.snapshot = {
            accounts: new Map(this.state.accounts),
            aliases: [...this.state.aliases.values()].sort((a, b) => b.created - a.created),
            pending: this.pending,
            error: this.error,
        };
        for (const l of this.listeners) l();
    }
}
