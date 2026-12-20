import type { Head, Replica } from "./lib/sync.ts";
import { SCHEMA, type Log, type Row } from "./lib/vault.ts";
import type { Keys } from "./vault.ts";

// One database for the user who unlocked here: the folded vault, which the next sync can always rebuild, and
// the outbox of unsent edits, in arrival order. "eider" beside it keeps the unlocked keys. The name carries the
// layout: a new layout is a new database, and tidy deletes the old one.
export const vaultName = (userId: string) => `eider-vault-v2-${userId}`;
const FOLD = ["accounts", "aliases", "meta"];

export function open(userId: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(vaultName(userId), 1);
        req.onupgradeneeded = () => {
            // Indexed by first, so a load reads items in the order they joined, with no sort.
            for (const s of ["accounts", "aliases"]) req.result.createObjectStore(s).createIndex("first", "first");
            req.result.createObjectStore("meta");
            req.result.createObjectStore("outbox", { autoIncrement: true });
        };
        req.onsuccess = () => {
            const db = req.result;
            // Another page wants this database deleted or upgraded: step aside. Unsent edits are already saved.
            db.onversionchange = () => {
                db.close();
                if (typeof location !== "undefined") location.reload();
            };
            resolve(db);
        };
        req.onerror = () => reject(req.error);
    });
}

// The browser keeps one vault: every other database Eider made, from another user or an older layout, goes.
// A database still open in another tab goes once that tab steps aside.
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

// Runs body in one transaction; result() is read once the transaction has committed.
function transact<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, body: (t: IDBTransaction) => () => T): Promise<T> {
    return new Promise((resolve, reject) => {
        const t = db.transaction(stores, mode);
        const result = body(t);
        t.oncomplete = () => resolve(result());
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
    });
}

// The head as stored, with the field set its fold was built from.
interface Meta extends Head {
    schema: string;
}

const meta = (cursor: string | null, count: number): Meta => ({ cursor, count, tag: crypto.randomUUID(), schema: SCHEMA });

const headOf = ({ cursor, count, tag }: Meta): Head => ({ cursor, count, tag });

// Keys and values from one store or index, in its order.
function readAll(from: IDBObjectStore | IDBIndex): () => Map<IDBValidKey, unknown> {
    const keys = from.getAllKeys();
    const values = from.getAll();
    return () => new Map(keys.result.map((k, i) => [k, values.result[i]]));
}

// The fold, one record per item. A fold built from another field set is reset, then rebuilt by sync.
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

// The unlocked keys, kept while "Stay unlocked" is on so a reload skips the passkey. A CryptoKey is stored as
// an object, so the DEK and KEK stay non-extractable. One record per browser; Lock deletes it. Storage can
// be unavailable; then the device just asks for a passkey.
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
