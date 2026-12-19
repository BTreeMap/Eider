// Client side of item sync, modeled in verify/tla/Sync.tla.
import type { Row } from "./vault.ts";

export interface Page {
    items: Row[];
    cursor: string;
    total?: number; // present only on the last page
}

// The replica's position. tag changes on every write, so equal heads mean equal replicas.
export interface Head {
    cursor: string | null;
    tag: string;
}

// The device's copy of the server rows, shared by every tab. Each method is one transaction.
export interface Replica {
    load(): Promise<{ head: Head; rows: Row[] }>;
    // Commits only if the head is still `from`; null means another tab wrote first.
    append(from: Head, rows: Row[], cursor: string): Promise<Head | null>;
    reset(): Promise<Head>;
}

// What the caller builds from the rows: replaced on load, extended on each page.
export interface Sink {
    replace(rows: readonly Row[]): void | Promise<void>;
    extend(rows: readonly Row[]): void | Promise<void>;
}

export type Fetch = (cursor: string | null) => Promise<Page>;

// The server no longer accepts the stored cursor, e.g. after its secret changed.
export class CursorRejected extends Error {
    constructor() {
        super("The server rejected the sync cursor.");
    }
}

const DISAGREE = "This device and the server disagree about your vault. Reload to try again.";

export class Mirror {
    private head: Head | null = null;
    private count = 0;
    private readonly replica: Replica;
    private readonly sink: Sink;

    constructor(replica: Replica, sink: Sink) {
        this.replica = replica;
        this.sink = sink;
    }

    async load(): Promise<void> {
        const { head, rows } = await this.replica.load();
        this.head = head;
        this.count = rows.length;
        await this.sink.replace(rows);
    }

    // On success the sink holds exactly the server's rows as of the last page, in server order.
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
            const next = await this.replica.append(head, page.items, page.cursor);
            if (!next) {
                await this.load();
                continue;
            }
            this.head = next;
            this.count += page.items.length;
            await this.sink.extend(page.items);
            if (page.total === undefined) continue;
            if (page.total === this.count) return;
            // A row committed behind the cursor, or the replica is damaged: start over, once.
            if (resets++) throw new Error(DISAGREE);
            await this.reset();
        }
    }

    private async reset() {
        this.head = await this.replica.reset();
        this.count = 0;
        await this.sink.replace([]);
    }
}
