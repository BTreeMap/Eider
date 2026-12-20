// Client side of item sync, modeled in verify/tla/Sync.tla.
import type { Row } from "./vault.ts";

export interface Page {
    items: Row[];
    cursor: string;
    total?: number; // present only on the last page
}

// The replica's position: its cursor, how many server rows it has folded, and a tag that changes on every
// write, so equal heads mean equal replicas.
export interface Head {
    cursor: string | null;
    count: number;
    tag: string;
}

// The device's folded copy of the vault, shared by every tab. S is the folded state, C what one page changes.
// Each method is one transaction. A load without state means an empty vault.
export interface Replica<S, C> {
    load(): Promise<{ head: Head; state?: S }>;
    // Commits only if the head is still `from`; null means another tab wrote first.
    commit(from: Head, change: C, cursor: string, count: number): Promise<Head | null>;
    reset(): Promise<void>;
}

// The tab's own state: replaced on load; fold applies a page whose first row sits at server position `at`,
// and returns what it changed.
export interface Sink<S, C> {
    replace(state?: S): void;
    fold(rows: readonly Row[], at: number): Promise<C>;
}

export type Fetch = (cursor: string | null) => Promise<Page>;

// The server no longer accepts the stored cursor, e.g. after its secret changed.
export class CursorRejected extends Error {
    constructor() {
        super("The server rejected the sync cursor.");
    }
}

const EMPTY: Head = { cursor: null, count: 0, tag: "" };

// Keeps nothing: every load starts from an empty vault. For a device that keeps no copy.
export function volatile<S, C>(from: Head = EMPTY): Replica<S, C> {
    let head = from;
    let n = 0;
    const move = (cursor: string | null, count: number) => (head = { cursor, count, tag: `v${++n}` });
    return {
        load: async () => ({ head: move(null, 0) }),
        commit: async (at, _change, cursor, count) => (at.tag === head.tag ? move(cursor, count) : null),
        reset: async () => void move(null, 0),
    };
}

const DISAGREE = "This device and the server disagree about your vault. Reload to try again.";

export class Mirror<S, C> {
    private head: Head | null = null;
    private replica: Replica<S, C>;
    private readonly sink: Sink<S, C>;

    constructor(replica: Replica<S, C>, sink: Sink<S, C>) {
        this.replica = replica;
        this.sink = sink;
    }

    async load(): Promise<void> {
        const { head, state } = await this.replica.load();
        this.head = head;
        this.sink.replace(state);
    }

    // The device stops keeping a copy: sync goes on from the same position, in memory only.
    detach(): void {
        this.replica = volatile(this.head ?? undefined);
    }

    // On success the sink holds the fold of exactly the server's rows as of the last page, in server order.
    async sync(fetch: Fetch): Promise<void> {
        if (!this.head) await this.load();
        let resets = 0;
        for (;;) {
            const head = this.head!;
            let page: Page;
            try {
                page = await fetch(head.cursor);
            } catch (e) {
                if (!(e instanceof CursorRejected) || head.cursor === null) throw e;
                if (resets++) throw new Error(DISAGREE, { cause: e });
                await this.reset();
                continue;
            }
            if (page.total === undefined && page.items.length === 0) throw new Error("The server sent an empty page. Reload to try again.");
            let next: Head | null;
            try {
                next = await this.replica.commit(head, await this.sink.fold(page.items, head.count), page.cursor, head.count + page.items.length);
            } catch (e) {
                this.head = null; // the sink holds a page the replica may lack: reload before syncing again
                throw e;
            }
            if (!next) {
                await this.load();
                continue;
            }
            this.head = next;
            if (page.total === undefined) continue;
            if (page.total === next.count) return;
            // A row committed behind the cursor, or the replica is damaged: start over, once.
            if (resets++) throw new Error(DISAGREE);
            await this.reset();
        }
    }

    private async reset() {
        await this.replica.reset();
        await this.load();
    }
}
