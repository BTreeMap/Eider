import type { Head, Replica } from "./lib/sync.ts";
import type { Row } from "./lib/vault.ts";
import type { Keys } from "./vault.ts";

const EMPTY: Head = { cursor: null, tag: "" };

const VERSION = 3;

// rows and outbox use auto-increment keys, so key order is arrival order.
// An upgrade rebuilds the replica, a cache the next sync refills, and keeps the outbox: its rows are unsent edits.
export function open(name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            for (const s of Array.from(db.objectStoreNames)) if (s !== "outbox") db.deleteObjectStore(s);
            db.createObjectStore("rows", { autoIncrement: true });
            db.createObjectStore("meta");
            if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { autoIncrement: true });
        };
        req.onsuccess = () => {
            const db = req.result;
            // A newer page wants to upgrade: step aside rather than block it. Unsent edits are already in the outbox.
            db.onversionchange = () => {
                db.close();
                if (typeof location !== "undefined") location.reload();
            };
            resolve(db);
        };
        req.onerror = () => reject(req.error);
    });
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

const newHead = (cursor: string | null): Head => ({ cursor, tag: crypto.randomUUID() });

export function replica(db: IDBDatabase): Replica {
    return {
        load: () =>
            transact(db, ["rows", "meta"], "readonly", (t) => {
                const rows = t.objectStore("rows").getAll();
                const head = t.objectStore("meta").get("head");
                return () => ({ head: (head.result as Head | undefined) ?? EMPTY, rows: rows.result as Row[] });
            }),
        append: (from, rows, cursor) =>
            transact(db, ["rows", "meta"], "readwrite", (t) => {
                let next: Head | null = null;
                const req = t.objectStore("meta").get("head");
                req.onsuccess = () => {
                    if (((req.result as Head | undefined) ?? EMPTY).tag !== from.tag) return;
                    next = newHead(cursor);
                    const store = t.objectStore("rows");
                    for (const row of rows) store.add(row);
                    t.objectStore("meta").put(next, "head");
                };
                return () => next;
            }),
        reset: () =>
            transact(db, ["rows", "meta"], "readwrite", (t) => {
                const next = newHead(null);
                t.objectStore("rows").clear();
                t.objectStore("meta").put(next, "head");
                return () => next;
            }),
    };
}

export const outbox = {
    entries: (db: IDBDatabase) =>
        transact(db, ["outbox"], "readonly", (t) => {
            const keys = t.objectStore("outbox").getAllKeys();
            const rows = t.objectStore("outbox").getAll();
            return () => (keys.result as number[]).map((k, i): [number, Row] => [k, rows.result[i] as Row]);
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
