import type { Head, Replica } from "./lib/sync.ts";
import { SCHEMA, type Log, type Row } from "./lib/vault.ts";
import type { Keys } from "./vault.ts";

// One per user: folded vault, which sync can rebuild, and outbox of unsent edits. Keys are in "eider".
// Layout is in name: new layout = new database, `tidy` deletes old one.
export const vaultName = (userId: string) => `eider-vault-v2-${userId}`;
const FOLD = ["accounts", "aliases", "meta"];

export function open(userId: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(vaultName(userId), 1);
        req.onupgradeneeded = () => {
            // Index order = join order: no sort at load.
            for (const s of ["accounts", "aliases"]) req.result.createObjectStore(s).createIndex("first", "first");
            req.result.createObjectStore("meta");
            req.result.createObjectStore("outbox", { autoIncrement: true });
        };
        req.onsuccess = () => {
            const db = req.result;
            // Other tab wants it deleted or upgraded: step aside. Unsent edits are saved.
            db.onversionchange = () => {
                db.close();
                if (typeof location !== "undefined") location.reload();
            };
            resolve(db);
        };
        req.onerror = () => reject(req.error);
    });
}

// One vault per browser: databases of other users and layouts go. One still open elsewhere goes when that tab steps aside.
export async function tidy(userId: string): Promise<void> {
    const keep = new Set(["eider", vaultName(userId)]);
    let all: IDBDatabaseInfo[];
    try {
        all = await indexedDB.databases();
    } catch {
        return;
    }
    const drop = (name: string) =>
        new Promise<void>((done) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = req.onerror = req.onblocked = () => done();
        });
    await Promise.all(all.flatMap(({ name }) => (name?.startsWith("eider") && !keep.has(name) ? [drop(name)] : [])));
}

// `result()` is read after commit.
function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, body: (t: IDBTransaction) => () => T): Promise<T> {
    return new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        const result = body(t);
        t.oncomplete = () => resolve(result());
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
    });
}

// With field set its fold was built from.
interface Meta extends Head {
    schema: string;
}

const meta = (cursor: string | null, count: number): Meta => ({ cursor, count, tag: crypto.randomUUID(), schema: SCHEMA });

const headOf = ({ cursor, count, tag }: Meta): Head => ({ cursor, count, tag });

// In order of store or index.
function readAll(from: IDBObjectStore | IDBIndex): () => Map<IDBValidKey, unknown> {
    const keys = from.getAllKeys();
    const values = from.getAll();
    return () => new Map(keys.result.map((k, i) => [k, values.result[i]]));
}

// Built from other field set: reset, sync rebuilds it.
export function replica(db: IDBDatabase): Replica<Log, Log> {
    const reset = () =>
        transact(db, FOLD, "readwrite", (t) => {
            for (const s of FOLD) t.objectStore(s).clear();
            t.objectStore("meta").put(meta(null, 0), "head");
            return () => undefined;
        });
    const load = async (): Promise<{ head: Head; state?: Log }> => {
        const read = await transact(db, FOLD, "readonly", (t) => {
            const head = t.objectStore("meta").get("head");
            const accounts = readAll(t.objectStore("accounts").index("first"));
            const aliases = readAll(t.objectStore("aliases").index("first"));
            return () => ({ head: head.result as Meta | undefined, state: { accounts: accounts(), aliases: aliases() } as Log });
        });
        if (read.head?.schema === SCHEMA) return { head: headOf(read.head), state: read.state };
        await reset();
        return load();
    };
    return {
        load,
        commit: (from, change, cursor, count) =>
            transact(db, FOLD, "readwrite", (t) => {
                let next: Head | null = null;
                const req = t.objectStore("meta").get("head");
                req.onsuccess = () => {
                    if ((req.result as Meta | undefined)?.tag !== from.tag) return;
                    for (const [k, e] of change.accounts) t.objectStore("accounts").put(e, k);
                    for (const [k, e] of change.aliases) t.objectStore("aliases").put(e, k);
                    const m = meta(cursor, count);
                    t.objectStore("meta").put(m, "head");
                    next = headOf(m);
                };
                return () => next;
            }),
        reset,
    };
}

export const outbox = {
    entries: (db: IDBDatabase) =>
        transact(db, ["outbox"], "readonly", (t) => {
            const all = readAll(t.objectStore("outbox"));
            return () => all() as Map<number, Row>;
        }),
    add: (db: IDBDatabase, row: Row) =>
        transact(db, ["outbox"], "readwrite", (t) => {
            const req = t.objectStore("outbox").add(row);
            return () => req.result as number;
        }),
    remove: (db: IDBDatabase, key: number) =>
        transact(db, ["outbox"], "readwrite", (t) => {
            t.objectStore("outbox").delete(key);
            return () => undefined;
        }),
};

// CryptoKey is stored as object, so DEK and KEK stay non-extractable. Lock deletes them.
// No storage: device asks for passkey.
function device(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open("eider", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("keys");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function onDevice<T>(mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
    try {
        const db = await device();
        try {
            return await transact(db, ["keys"], mode, (t) => {
                const req = body(t.objectStore("keys"));
                return () => req?.result as T;
            });
        } finally {
            db.close();
        }
    } catch {
        return undefined;
    }
}

export const kept = {
    get: () => onDevice<Keys>("readonly", (s) => s.get("unlocked")),
    put: (keys: Keys) => onDevice<void>("readwrite", (s) => void s.put(keys, "unlocked")),
    clear: () => onDevice<void>("readwrite", (s) => void s.delete("unlocked")),
};
