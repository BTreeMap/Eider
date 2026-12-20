// Scenarios from verify/tla/Sync.tla, run against the real Mirror.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blind, MemReplica, randomSchedules, Server, Tab, seqs, sorted } from "./fake.ts";
import { Mirror, volatile, type Replica } from "./sync.ts";
import type { Row } from "./vault.ts";

test("sync pages through the server in order and resumes from the cursor", async () => {
    const server = new Server(3);
    const replica = new MemReplica();
    const tab = new Tab(replica, server);
    server.add(10);
    await tab.sync();
    assert.deepEqual(seqs(tab.view), sorted(server.committed));
    server.add(2);
    let fetched = 0;
    await tab.mirror.sync(async (c) => (fetched++, server.page(c)));
    assert.equal(fetched, 1);
    assert.deepEqual(seqs(tab.view), sorted(server.committed));
});

test("a row committed behind the cursor forces one reset and is not lost", async () => {
    const server = new Server(2);
    const tab = new Tab(new MemReplica(), server);
    const late = server.insert();
    server.add(1);
    await tab.sync();
    assert.deepEqual(seqs(tab.view), [2]);
    server.commit(late);
    await tab.sync();
    assert.deepEqual(seqs(tab.view), [1, 2]);
});

test("a crash at any step loses nothing and duplicates nothing", async () => {
    // Four pages of one row: each has a fetch, a fold and a commit, and the crash hits one of those twelve steps.
    for (let step = 1; step <= 12; step++) {
        const server = new Server(1);
        const replica = new MemReplica();
        server.add(4);
        let calls = 0;
        const crash = () => {
            if (++calls === step) throw new Error(`crash at step ${step}`);
        };
        const committing: Replica<Row[], Row[]> = {
            load: () => replica.load(),
            reset: () => replica.reset(),
            commit: async (from, rows, cursor, count) => {
                const head = await replica.commit(from, rows, cursor, count);
                crash();
                return head;
            },
        };
        const crashing = new Mirror(committing, { replace: () => {}, fold: async (rows) => (crash(), [...rows]) });
        await crashing.sync(async (c) => (crash(), server.page(c))).catch(() => {});
        const reloaded = new Tab(replica, server);
        await reloaded.sync();
        assert.deepEqual(seqs(replica.rows), [1, 2, 3, 4]);
    }
});

test("a failed commit makes the next sync reload the tab first", async () => {
    const server = new Server(2);
    const replica = new MemReplica();
    server.add(3);
    let fail = true;
    const flaky: Replica<Row[], Row[]> = {
        load: () => replica.load(),
        reset: () => replica.reset(),
        commit: (from, rows, cursor, count) => {
            if (fail) return ((fail = false), Promise.reject(new Error("quota")));
            return replica.commit(from, rows, cursor, count);
        },
    };
    const tab = new Tab(flaky, server);
    await assert.rejects(tab.sync(), /quota/);
    assert.deepEqual(seqs(tab.view), [1, 2], "the tab folded a page the replica never stored");
    await tab.sync();
    assert.deepEqual(seqs(tab.view), [1, 2, 3]);
    assert.deepEqual(seqs(replica.rows), [1, 2, 3]);
});

test("two tabs fetching the same page save it once", async () => {
    const server = new Server(2);
    const replica = new MemReplica();
    server.add(3);
    const a = new Tab(replica, server);
    const b = new Tab(replica, server);
    await a.mirror.load();
    await b.mirror.load();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = a.mirror.sync(async (c) => {
        const page = server.page(c);
        await gate;
        return page;
    });
    await b.sync();
    release();
    await slow;
    assert.deepEqual(seqs(replica.rows), [1, 2, 3]);
    assert.deepEqual(seqs(a.view), [1, 2, 3]);
});

test("a rejected cursor resets once and resyncs everything", async () => {
    const server = new Server(2);
    const replica = new MemReplica();
    const tab = new Tab(replica, server);
    server.add(3);
    await tab.sync();
    server.rotate();
    server.add(1);
    await tab.sync();
    assert.deepEqual(seqs(tab.view), [1, 2, 3, 4]);
    assert.deepEqual(seqs(replica.rows), [1, 2, 3, 4]);
    const reloaded = new Tab(replica, server);
    await reloaded.sync();
    assert.deepEqual(seqs(reloaded.view), [1, 2, 3, 4], "the replica's new cursor is accepted");
});

test("a cursor rejected twice in one sync fails it", async () => {
    const server = new Server(1);
    const replica = new MemReplica();
    server.add(3);
    await new Tab(replica, server).sync();
    const mirror = new Mirror(replica, blind);
    await assert.rejects(
        mirror.sync(async (c) => {
            if (c !== null) server.rotate();
            return server.page(c);
        }),
        /disagree/,
    );
});

test("a second mismatch fails the sync and leaves an ordered replica", async () => {
    const server = new Server(2);
    const replica = new MemReplica();
    server.add(3);
    const mirror = new Mirror(replica, blind);
    await assert.rejects(
        mirror.sync(async (c) => {
            const page = server.page(c);
            return page.total === undefined ? page : { ...page, total: page.total + 1 };
        }),
        /disagree/,
    );
    assert.deepEqual(seqs(replica.rows), [1, 2, 3]);
});

test("an empty page that is not the last is rejected", async () => {
    const mirror = new Mirror(new MemReplica(), blind);
    await assert.rejects(mirror.sync(async () => ({ items: [], cursor: "0" })), /empty page/);
});

test("a device that keeps no copy downloads everything on each load", async () => {
    const server = new Server(2);
    const replica = volatile<Row[], Row[]>();
    server.add(3);
    const tab = new Tab(replica, server);
    await tab.sync();
    server.add(1);
    let fetched = 0;
    await tab.mirror.sync(async (c) => (fetched++, server.page(c)));
    assert.equal(fetched, 1, "within one load, sync resumes from the cursor");
    const reloaded = new Tab(replica, server);
    await reloaded.sync();
    assert.deepEqual(seqs(reloaded.view), [1, 2, 3, 4], "a reload starts from nothing");
});

test("detaching keeps the position and stops writing the replica", async () => {
    const server = new Server(2);
    const replica = new MemReplica();
    server.add(3);
    const tab = new Tab(replica, server);
    await tab.sync();
    tab.mirror.detach();
    server.add(2);
    let fetched = 0;
    await tab.mirror.sync(async (c) => (fetched++, server.page(c)));
    assert.equal(fetched, 1);
    assert.deepEqual(seqs(tab.view), [1, 2, 3, 4, 5]);
    assert.deepEqual(seqs(replica.rows), [1, 2, 3], "the replica stays as it was");
});

test("random schedules of commits, tabs and crashes keep every invariant", async () => {
    await randomSchedules(300, async () => {
        const replica = new MemReplica();
        return [replica, replica];
    });
});
