// Modeled in verify/tla/Sync.tla.
import type { Row } from "./vault.ts";

// Rows commit in server order, so none lands behind cursor.
export interface Page {
    items: Row[];
    cursor: string;
    more: boolean;
}

// Tag changes with every write: same head, same replica. `count` = position of next row.
export interface Head {
    cursor: string | null;
    count: number;
    tag: string;
}

// Shared by all tabs. S = folded state, C = what one page changes. Each method = one transaction.
export interface Replica<S, C> {
    load(): Promise<{ head: Head; state?: S }>;
    // Null: head is not `from` any more, other tab wrote first.
    commit(from: Head, change: C, cursor: string, count: number): Promise<Head | null>;
    reset(): Promise<void>;
}

// `at` = server position of page's first row.
export interface Sink<S, C> {
    replace(state?: S): void;
    fold(rows: readonly Row[], at: number): Promise<C>;
}

export type Fetch = (cursor: string | null) => Promise<Page>;

// Its secret changed, or restore lost cursor's row.
export class CursorRejected extends Error {
    constructor() {
        super("The server rejected the sync cursor.");
    }
}

const EMPTY: Head = { cursor: null, count: 0, tag: "" };

// For device that keeps no copy.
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

    // No: sink is empty because nobody asked, not because vault is.
    get isKnown(): boolean {
        return this.head?.cursor != null;
    }

    async load(): Promise<void> {
        const { head, state } = await this.replica.load();
        this.head = head;
        this.sink.replace(state);
    }

    // Goes on from same position, in memory.
    detach(): void {
        this.replica = volatile(this.head ?? undefined);
    }

    // Afterwards sink = fold of server's rows as of last page. Refused cursor: start over, once.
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
            if (page.more && page.items.length === 0) throw new Error("The server sent an empty page. Reload to try again.");
            // No write: other tabs keep their heads.
            if (page.items.length === 0 && page.cursor === head.cursor) return;
            let next: Head | null;
            try {
                next = await this.replica.commit(head, await this.sink.fold(page.items, head.count), page.cursor, head.count + page.items.length);
            } catch (e) {
                this.head = null; // sink may be ahead of replica: reload first
                throw e;
            }
            if (!next) {
                await this.load();
                continue;
            }
            this.head = next;
            if (!page.more) return;
        }
    }

    private async reset() {
        await this.replica.reset();
        await this.load();
    }
}
