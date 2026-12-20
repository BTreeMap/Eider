import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as idb from "./idb.ts";
import { randomSchedules, row } from "./lib/fake.ts";
import type { Replica } from "./lib/sync.ts";
import { emptyLog, username, type Log, type Row } from "./lib/vault.ts";

let n = 0;
const fresh = () => `test-${n++}`;
const alice = username("alice")!;

const change = (token: string, first = 0): Log => {
    const log = emptyLog();
    log.accounts.set(alice, { fields: { token }, ivs: [token], first });
    return log;
};

// Each row as its own account, so the generic sync schedules run over the real stores.
function asRows(r: Replica<Log, Log>): Replica<Row[], Row[]> {
    const log = (rows: readonly Row[]) => {
        const l = emptyLog();
        for (const x of rows) l.accounts.set(username(`u${x.ciphertext}`)!, { fields: {}, ivs: [x.ciphertext], first: Number(x.ciphertext) });
        return l;
    };
    return {
        load: async () => {
            const { head, state } = await r.load();
            const seqs = [...(state?.accounts.values() ?? [])].map((e) => Number(e.ivs[0]));
            return { head, state: seqs.sort((a, b) => a - b).map(row) };
        },
        commit: (from, rows, cursor, count) => r.commit(from, log(rows), cursor, count),
        reset: () => r.reset(),
    };
}

const names = async () => (await indexedDB.databases()).map((d) => d.name).sort();

test("a commit lands only against the current head", async () => {
    const r = idb.replica(await idb.open(fresh()));
    const empty = await r.load();
    assert.deepEqual([empty.head.cursor, empty.head.count, empty.state?.accounts.size], [null, 0, 0]);
    const h1 = await r.commit(empty.head, change("t1"), "2", 2);
    assert.ok(h1);
    assert.deepEqual([h1.cursor, h1.count], ["2", 2]);
    assert.equal(await r.commit(empty.head, change("t2"), "3", 3), null, "a stale head writes nothing");
    const after = await r.load();
    assert.deepEqual(after.head, h1);
    assert.deepEqual(after.state?.accounts.get(alice), { fields: { token: "t1" }, ivs: ["t1"], first: 0 });
});

test("a load lists items in the order they joined, not by key", async () => {
    const r = idb.replica(await idb.open(fresh()));
    const log = emptyLog();
    for (const [name, first] of [["alice", 7], ["zed", 3], ["bob", 5]] as const) log.accounts.set(username(name)!, { fields: {}, ivs: [], first });
    await r.commit((await r.load()).head, log, "8", 8);
    assert.deepEqual([...(await r.load()).state!.accounts.keys()], ["zed", "bob", "alice"]);
});

test("reset clears the fold and invalidates every older head", async () => {
    const r = idb.replica(await idb.open(fresh()));
    const h1 = await r.commit((await r.load()).head, change("t1"), "1", 1);
    assert.ok(h1);
    await r.reset();
    const after = await r.load();
    assert.deepEqual([after.head.cursor, after.head.count, after.state?.accounts.size], [null, 0, 0]);
    assert.notEqual(after.head.tag, h1.tag);
    assert.equal(await r.commit(h1, change("t2"), "2", 2), null);
});

test("two handles on one database: exactly one wins the same page", async () => {
    const user = fresh();
    const a = idb.replica(await idb.open(user));
    const b = idb.replica(await idb.open(user));
    const head = (await a.load()).head;
    const [ra, rb] = await Promise.all([a.commit(head, change("a"), "1", 1), b.commit(head, change("b"), "1", 1)]);
    assert.equal([ra, rb].filter(Boolean).length, 1);
    assert.equal((await b.load()).head.count, 1);
});

test("a fold built from another field set starts over", async () => {
    const db = await idb.open(fresh());
    const r = idb.replica(db);
    await r.commit((await r.load()).head, change("t1"), "1", 1);
    await new Promise<void>((resolve) => {
        const t = db.transaction("meta", "readwrite");
        const meta = t.objectStore("meta");
        const req = meta.get("head");
        req.onsuccess = () => meta.put({ ...req.result, schema: "account:token" }, "head");
        t.oncomplete = () => resolve();
    });
    const after = await r.load();
    assert.deepEqual([after.head.cursor, after.head.count, after.state?.accounts.size], [null, 0, 0]);
});

test("outbox keeps insertion order and removes by key", async () => {
    const db = await idb.open(fresh());
    const keys = [];
    for (const s of [3, 1, 2]) keys.push(await idb.outbox.add(db, row(s)));
    await idb.outbox.remove(db, keys[1]);
    const entries = await idb.outbox.entries(db);
    assert.deepEqual([...entries.keys()], [keys[0], keys[2]]);
    assert.deepEqual([...entries.values()], [row(3), row(2)]);
});

test("the browser keeps one vault: tidy deletes every other Eider database", async () => {
    const me = fresh();
    const other = fresh();
    const make = (name: string) =>
        new Promise<void>((resolve) => {
            const req = indexedDB.open(name);
            req.onsuccess = () => (req.result.close(), resolve());
        });
    (await idb.open(me)).close();
    (await idb.open(other)).close();
    await idb.kept.clear(); // creates "eider", the keys database
    await make("eider-1f0c2b8e-0000-4000-8000-000000000000");
    await make("unrelated");
    await idb.tidy(me);
    const left = await names();
    assert.ok(left.includes("eider") && left.includes(`eider-vault-${me}`) && left.includes("unrelated"));
    assert.ok(!left.includes(`eider-vault-${other}`) && !left.includes("eider-1f0c2b8e-0000-4000-8000-000000000000"));
});

test("an open vault steps aside when its database is deleted", async () => {
    const user = fresh();
    const db = await idb.open(user);
    let closed = false;
    const close = db.close.bind(db);
    db.close = () => ((closed = true), close());
    await new Promise<void>((resolve, reject) => {
        const req = indexedDB.deleteDatabase(`eider-vault-${user}`);
        req.onblocked = () => reject(new Error("delete blocked"));
        req.onsuccess = () => resolve();
    });
    assert.ok(closed);
});

test("random schedules over IndexedDB keep every invariant", async () => {
    await randomSchedules(100, async () => {
        const user = fresh();
        return [asRows(idb.replica(await idb.open(user))), asRows(idb.replica(await idb.open(user)))];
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
