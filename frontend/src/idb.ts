export type Store = "rows" | "outbox" | "meta";

export function open(name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => {
            req.result.createObjectStore("rows", { keyPath: "seq" });
            req.result.createObjectStore("outbox", { keyPath: "key" });
            req.result.createObjectStore("meta");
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
export const count = (db: IDBDatabase, name: Store) => done(store(db, name, "readonly").count());
export const get = <T>(db: IDBDatabase, name: Store, key: IDBValidKey) =>
    done(store(db, name, "readonly").get(key)) as Promise<T | undefined>;
export const put = (db: IDBDatabase, name: Store, value: unknown, key?: IDBValidKey) =>
    done(store(db, name, "readwrite").put(value, key));
export const del = (db: IDBDatabase, name: Store, key: IDBValidKey) => done(store(db, name, "readwrite").delete(key));
export const clear = (db: IDBDatabase, name: Store) => done(store(db, name, "readwrite").clear());
