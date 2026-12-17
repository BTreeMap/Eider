import { api, explain } from "./api.ts";
import * as idb from "./idb.ts";
import { decode, encode } from "./lib/b64.ts";
import { itemAad, openItem, sealItem } from "./lib/crypto.ts";
import { fold, keepsFixedFields, parseBody, type Account, type Alias, type Body, type Entry, type Row } from "./lib/vault.ts";

export interface Keys {
    userId: string;
    dek: CryptoKey;
    kek: CryptoKey;
    wrappedDek: Uint8Array<ArrayBuffer>;
}

export interface Snapshot {
    accounts: Entry<Account>[];
    aliases: Entry<Alias>[];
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
    private entries = new Map<string, Entry>();
    private pending = 0;
    private error: string | null = null;
    private flushing: Promise<void> = Promise.resolve();
    private listeners = new Set<() => void>();
    private snapshot: Snapshot = { accounts: [], aliases: [], pending: 0, error: null };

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

    async save(id: string | null, body: Body): Promise<string> {
        const itemId = id ?? crypto.randomUUID();
        const cur = this.entries.get(itemId);
        if (cur && !keepsFixedFields(cur.body, body)) throw new Error("This field cannot change.");
        const ct = await sealItem(this.keys.dek, itemAad(this.keys.userId, itemId), JSON.stringify(body));
        const row: Row = { item_id: itemId, ciphertext: encode(ct) };
        await idb.put(this.db, "outbox", row);
        this.entries.set(itemId, { id: itemId, body });
        this.pending++;
        this.emit();
        void this.flush();
        return itemId;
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

    private async decrypt(row: Row): Promise<Entry | null> {
        try {
            const aad = itemAad(this.keys.userId, row.item_id);
            const body = parseBody(await openItem(this.keys.dek, aad, decode(row.ciphertext)));
            return body && { id: row.item_id, body };
        } catch {
            return null;
        }
    }

    private async absorb(rows: Row[]) {
        const opened = (await Promise.all(rows.map((r) => this.decrypt(r)))).filter((e) => e !== null);
        this.entries = fold([...this.entries.values(), ...opened]);
    }

    private fail(e: unknown) {
        this.error = explain(e);
        this.emit();
    }

    private emit() {
        const all = [...this.entries.values()];
        this.snapshot = {
            accounts: all.filter((e): e is Entry<Account> => e.body.type === "account"),
            aliases: all
                .filter((e): e is Entry<Alias> => e.body.type === "alias")
                .sort((a, b) => b.body.created - a.body.created),
            pending: this.pending,
            error: this.error,
        };
        for (const l of this.listeners) l();
    }
}
