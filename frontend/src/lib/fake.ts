// Test doubles for sync: the items table, an in-memory replica, tabs.
import assert from "node:assert/strict";
import { CursorRejected, Mirror, type Fetch, type Head, type Page, type Replica, type Sink } from "./sync.ts";
import type { Row } from "./vault.ts";

export const row = (seq: number): Row => ({ ciphertext: String(seq) });
export const seqs = (rows: readonly Row[]) => rows.map((r) => Number(r.ciphertext));
export const sorted = (s: Iterable<number>) => [...s].sort((a, b) => a - b);

// One user's rows. append's lock means one insert in flight at a time, so rows commit in seq order; an insert can
// roll back and leave its seq unused. A restore goes back to the rows up to some seq, and seq values are never drawn
// again. A page holds at most `limit` rows and at least one when any follow; `cut` can end it sooner, as the byte
// budget does.
export class Server {
    private next = 1;
    private key = 0;
    pending: number | null = null;
    readonly committed = new Set<number>();
    limit: number;
    cut: (most: number) => number;

    constructor(limit = 2, cut = (most: number) => most) {
        this.limit = limit;
        this.cut = cut;
    }

    insert(): number {
        assert.equal(this.pending, null, "one insert at a time");
        this.pending = this.next++;
        return this.pending;
    }

    commit() {
        assert.notEqual(this.pending, null);
        this.committed.add(this.pending!);
        this.pending = null;
    }

    rollback() {
        this.pending = null;
    }

    add(n: number) {
        for (let i = 0; i < n; i++) {
            this.insert();
            this.commit();
        }
    }

    restore(upTo: number) {
        for (const s of this.committed) if (s > upTo) this.committed.delete(s);
        this.pending = null;
    }

    // A new server secret: every cursor signed before it is refused.
    rotate() {
        this.key++;
    }

    page(cursor: string | null): Page & { snap: number[] } {
        let from = 0;
        if (cursor !== null) {
            const [key, seq] = cursor.split(".").map(Number);
            if (key !== this.key || (seq !== 0 && !this.committed.has(seq))) throw new CursorRejected();
            from = seq;
        }
        const after = sorted(this.committed).filter((s) => s > from);
        const n = after.length && Math.max(1, this.cut(Math.min(this.limit, after.length)));
        const items = after.slice(0, n);
        return { items: items.map(row), cursor: `${this.key}.${items.at(-1) ?? from}`, more: n < after.length, snap: sorted(this.committed) };
    }
}

// Folds rows by keeping them in order, the replica verify/tla/Sync.tla describes. Same contract as
// idb.replica: every call is atomic, commit checks the tag.
export class MemReplica implements Replica<Row[], Row[]> {
    rows: Row[] = [];
    head: Head = { cursor: null, count: 0, tag: "" };
    private n = 0;

    async load() {
        return { head: this.head, state: [...this.rows] };
    }

    async commit(from: Head, rows: Row[], cursor: string, count: number) {
        if (from.tag !== this.head.tag) return null;
        this.rows.push(...rows);
        const s = seqs(this.rows);
        for (let i = 1; i < s.length; i++) assert.ok(s[i - 1] < s[i], `replica out of order: ${s}`);
        this.head = { cursor, count, tag: String(++this.n) };
        return this.head;
    }

    async reset() {
        this.rows = [];
        this.head = { cursor: null, count: 0, tag: String(++this.n) };
    }
}

// Applies nothing; folding a page changes exactly its rows.
export const blind: Sink<Row[], Row[]> = { replace: () => {}, fold: async (rows) => [...rows] };

// A tab: a Mirror plus the rows its state was folded from, the snapshot its last page saw, and its fetch count.
export class Tab {
    view: Row[] = [];
    snap: number[] = [];
    fetches = 0;
    readonly mirror: Mirror<Row[], Row[]>;
    readonly fetch: Fetch;

    constructor(replica: Replica<Row[], Row[]>, server: Server, delay: () => Promise<void> = async () => {}) {
        this.mirror = new Mirror(replica, {
            replace: (rows = []) => void (this.view = [...rows]),
            fold: async (rows) => (this.view.push(...rows), [...rows]),
        });
        this.fetch = async (cursor) => {
            this.fetches++;
            await delay();
            const { snap, ...page } = server.page(cursor);
            if (!page.more) this.snap = snap;
            await delay();
            return page;
        };
    }

    async sync() {
        await this.mirror.sync(this.fetch);
        assert.deepEqual(seqs(this.view), this.snap, "a successful sync shows exactly the snapshot");
    }
}

// Seeded so a failure reproduces.
export function rng(seed: number) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Two tabs on one replica (one handle each) race a writer, rollbacks, restores, secret changes, short pages and
// reloads; every sync must show its snapshot.
export async function randomSchedules(seeds: number, replicas: (seed: number) => Promise<[Replica<Row[], Row[]>, Replica<Row[], Row[]>]>) {
    for (let seed = 1; seed <= seeds; seed++) {
        const rand = rng(seed);
        const server = new Server(1 + Math.floor(rand() * 3), (most) => 1 + Math.floor(rand() * most));
        const handles = await replicas(seed);
        const delay = async () => {
            for (let i = Math.floor(rand() * 4); i > 0; i--) await new Promise((r) => setImmediate(r));
        };
        const tabs = handles.map((r) => new Tab(r, server, delay));
        const writer = (async () => {
            for (let i = 0; i < 12; i++) {
                const r = rand();
                if (server.pending === null) server.insert();
                else if (r < 0.8) server.commit();
                else server.rollback();
                if (rand() < 0.05) server.restore(Math.floor(rand() * (Math.max(0, ...server.committed) + 1)));
                if (rand() < 0.1) tabs[0] = new Tab(handles[0], server, delay); // reload
                if (rand() < 0.05) server.rotate();
                await delay();
            }
            if (server.pending !== null) server.commit();
        })();
        const runs = tabs.map(async (_, i) => {
            for (let round = 0; round < 4; round++) {
                await tabs[i].sync().catch((e: Error) => assert.match(e.message, /disagree/));
                await delay();
            }
        });
        await Promise.all([writer, ...runs]);
        for (const tab of tabs) {
            await tab.sync();
            assert.deepEqual(seqs(tab.view), sorted(server.committed), `seed ${seed}`);
        }
        const { head, state } = await handles[0].load();
        assert.deepEqual(seqs(state ?? []), sorted(server.committed), `seed ${seed}`);
        assert.equal(head.count, server.committed.size, `seed ${seed}`);
    }
}
