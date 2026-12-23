import { useMemo, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Empty } from "#kit/Animal.tsx";
import { eider } from "../face.tsx";
import { searcher, type Alias } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasList, STEP } from "./AliasList.tsx";
import { Folder } from "./Folder.tsx";
import type { Go, View } from "./view.ts";

type AliasesView = Extract<View, { page: "aliases" }>;

export function Aliases({ vault, snap, view, go, amend }: { vault: Vault; snap: Snapshot; view: AliasesView; go: Go; amend: Go }) {
    const { archived = false, query = "", shown = STEP } = view;
    const [search] = useState(searcher);
    const hits = useMemo(() => search(snap.aliases, query), [search, snap.aliases, query]);
    const [live, tucked] = useMemo(() => {
        const split: [Alias[], Alias[]] = [[], []];
        for (const a of hits) split[a.archived ? 1 : 0].push(a);
        return split;
    }, [hits]);
    const list = (aliases: readonly Alias[], folder?: ReactNode) => (
        <AliasList vault={vault} snap={snap} aliases={aliases} go={go} shown={shown} onMore={() => amend({ ...view, shown: shown + STEP })}>
            {folder}
        </AliasList>
    );

    if (archived) {
        return (
            <section className="group">
                <h2>Archived</h2>
                {list(tucked)}
            </section>
        );
    }
    // A search finds archived aliases too. Without one, they stay behind their own row.
    const searching = query.trim() !== "";
    const rows = searching ? [...live, ...tucked] : live;
    return (
        <section className="group">
            <label className="field">
                <Search size={20} aria-hidden />
                <input type="search" aria-label="Search aliases" placeholder="Search" value={query} onChange={(e) => amend({ ...view, query: e.target.value, shown: STEP })} />
            </label>
            {rows.length === 0 && (searching || tucked.length === 0) && <Empty face={eider}>{searching ? "Nothing found" : "No aliases yet"}</Empty>}
            {list(rows, !searching && tucked.length > 0 && <Folder count={tucked.length} onOpen={() => go({ page: "aliases", archived: true })} />)}
        </section>
    );
}
