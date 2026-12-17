export type Store = "rows" | "outbox" | "meta";

// rows and outbox use auto-increment keys, so key order is arrival order.
export function open(name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 2);
        req.onupgradeneeded = () => {
            const db = req.result;
            for (const s of Array.from(db.objectStoreNames)) db.deleteObjectStore(s);
            db.createObjectStore("rows", { autoIncrement: true });
            db.createObjectStore("outbox", { autoIncrement: true });
            db.createObjectStore("meta");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function done<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function store(db: IDBDatabase, name: Store, mode: IDBTransactionMode): IDBObjectStore {
    return db.transaction(name, mode).objectStore(name);
}

export const all = <T>(db: IDBDatabase, name: Store) => done(store(db, name, "readonly").getAll()) as Promise<T[]>;
export const keys = (db: IDBDatabase, name: Store) => done(store(db, name, "readonly").getAllKeys());
export const count = (db: IDBDatabase, name: Store) => done(store(db, name, "readonly").count());
export const get = <T>(db: IDBDatabase, name: Store, key: IDBValidKey) =>
    done(store(db, name, "readonly").get(key)) as Promise<T | undefined>;
export const put = (db: IDBDatabase, name: Store, value: unknown, key?: IDBValidKey) =>
    done(store(db, name, "readwrite").put(value, key));
export const del = (db: IDBDatabase, name: Store, key: IDBValidKey) => done(store(db, name, "readwrite").delete(key));
export const clear = (db: IDBDatabase, name: Store) => done(store(db, name, "readwrite").clear());
