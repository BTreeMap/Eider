import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as idb from "./idb.ts";
import { randomSchedules, row, seqs } from "./lib/fake.ts";
import type { Replica } from "./lib/sync.ts";

let n = 0;
const fresh = () => `test-${n++}`;

// Checks after every append that the replica holds no row twice and stays in order.
function ordered(r: Replica): Replica {
    return {
        load: () => r.load(),
        reset: () => r.reset(),
        append: async (from, rows, cursor) => {
            const head = await r.append(from, rows, cursor);
            const s = seqs((await r.load()).rows);
            for (let i = 1; i < s.length; i++) assert.ok(s[i - 1] < s[i], `replica out of order: ${s}`);
            return head;
        },
    };
}

test("append commits only against the current head", async () => {
    const r = idb.replica(await idb.open(fresh()));
    const empty = await r.load();
    assert.deepEqual(empty.rows, []);
    assert.equal(empty.head.cursor, null);
    const h1 = await r.append(empty.head, [row(1), row(2)], "2");
    assert.ok(h1);
    assert.equal(h1.cursor, "2");
    assert.equal(await r.append(empty.head, [row(3)], "3"), null, "a stale head writes nothing");
    const after = await r.load();
    assert.deepEqual(seqs(after.rows), [1, 2]);
    assert.deepEqual(after.head, h1);
});

test("reset clears rows and invalidates every older head", async () => {
    const r = idb.replica(await idb.open(fresh()));
    const h1 = await r.append((await r.load()).head, [row(1)], "1");
    assert.ok(h1);
    const h2 = await r.reset();
    assert.equal(h2.cursor, null);
    assert.notEqual(h2.tag, h1.tag);
    assert.equal(await r.append(h1, [row(2)], "2"), null);
    assert.deepEqual((await r.load()).rows, []);
});

test("two handles on one database see each other's writes", async () => {
    const name = fresh();
    const a = idb.replica(await idb.open(name));
    const b = idb.replica(await idb.open(name));
    const head = (await a.load()).head;
    const [ra, rb] = await Promise.all([a.append(head, [row(1)], "1"), b.append(head, [row(1)], "1")]);
    assert.equal([ra, rb].filter(Boolean).length, 1, "exactly one tab wins the same page");
    assert.deepEqual(seqs((await b.load()).rows), [1]);
});

test("outbox keeps insertion order and removes by key", async () => {
    const db = await idb.open(fresh());
    const keys = [];
    for (const s of [3, 1, 2]) keys.push(await idb.outbox.add(db, row(s)));
    await idb.outbox.remove(db, keys[1]);
    const entries = await idb.outbox.entries(db);
    assert.deepEqual(entries.map(([k]) => k), [keys[0], keys[2]]);
    assert.deepEqual(seqs(entries.map(([, r]) => r)), [3, 2]);
});

test("an upgrade keeps unsent edits and rebuilds the replica", async () => {
    const name = fresh();
    const old = await new Promise<IDBDatabase>((resolve) => {
        const req = indexedDB.open(name, 2);
        req.onupgradeneeded = () => {
            req.result.createObjectStore("rows", { autoIncrement: true }).add(row(1));
            req.result.createObjectStore("outbox", { autoIncrement: true }).add(row(9));
            req.result.createObjectStore("cursor");
        };
        req.onsuccess = () => resolve(req.result);
    });
    old.close();
    const db = await idb.open(name);
    assert.deepEqual([...db.objectStoreNames].sort(), ["meta", "outbox", "rows"]);
    assert.deepEqual(seqs((await idb.outbox.entries(db)).map(([, r]) => r)), [9]);
    assert.deepEqual((await idb.replica(db).load()).rows, []);
});

test("an open database steps aside for a newer version", async () => {
    const name = fresh();
    const db = await idb.open(name);
    let closed = false;
    const close = db.close.bind(db);
    db.close = () => ((closed = true), close());
    await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open(name, 99);
        req.onblocked = () => reject(new Error("upgrade blocked"));
        req.onsuccess = () => (req.result.close(), resolve());
    });
    assert.ok(closed);
});

test("random schedules over IndexedDB keep every invariant", async () => {
    await randomSchedules(100, async () => {
        const name = fresh();
        return [ordered(idb.replica(await idb.open(name))), ordered(idb.replica(await idb.open(name)))];
    });
});

test("kept keys survive a reopen and stay non-extractable; clear removes them", async () => {
    const dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const kek = await crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, false, ["wrapKey", "unwrapKey"]);
    await idb.kept.put({ userId: "u", dek, kek, wrappedDek: new Uint8Array([1, 2]) });
    const back = await idb.kept.get();
    assert.equal(back?.userId, "u");
    assert.equal(back?.dek.extractable, false);
    const iv = new Uint8Array(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, back!.dek, new Uint8Array([7]));
    assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, dek, ct)), new Uint8Array([7]));
    await idb.kept.clear();
    assert.equal(await idb.kept.get(), undefined);
});
