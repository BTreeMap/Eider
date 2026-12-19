import { useState } from "react";
import { Mail, RefreshCw } from "lucide-react";
import { ddg } from "../relay.ts";
import { matches, statusText, type Account, type Alias } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { day } from "./format.ts";
import { Button, Card, CopyButton, IconButton, Notice } from "./kit.tsx";
import { INLINE, INPUT, MONO, ROW, ROW_ICON } from "./style.ts";
import { Write } from "./Write.tsx";
import { useAction } from "./useAction.ts";

const STEP = 100;

export function Aliases({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    const [query, setQuery] = useState("");
    const [shown, setShown] = useState(STEP);
    const hits = snap.aliases.filter((a) => matches(a, snap.accounts.get(a.account), query));
    // With one Duck account, naming it on every alias is noise.
    const many = snap.accounts.size > 1;

    return (
        <div className="grid grid-cols-1 gap-4">
            <input
                type="search"
                aria-label="Search aliases"
                placeholder={`Search ${snap.aliases.length} aliases`}
                className={INPUT}
                value={query}
                onChange={(e) => {
                    setQuery(e.target.value);
                    setShown(STEP);
                }}
            />
            {hits.length === 0 && <p className="py-2 text-center text-muted">{snap.aliases.length ? "No matches" : "No aliases yet"}</p>}
            <ul className="grid grid-cols-1 gap-3">
                {hits.slice(0, shown).map((a) => (
                    <AliasRow key={a.address} vault={vault} alias={a} account={snap.accounts.get(a.account)} many={many} />
                ))}
            </ul>
            {hits.length > shown && (
                <div className="flex justify-center">
                    <Button tone="quiet" onClick={() => setShown(shown + STEP)}>
                        Show {Math.min(STEP, hits.length - shown)} more
                    </Button>
                </div>
            )}
        </div>
    );
}

function AliasRow({ vault, alias: a, account, many }: { vault: Vault; alias: Alias; account: Account | undefined; many: boolean }) {
    const { busy, error, run } = useAction();
    const [writing, setWriting] = useState(false);
    const save = (set: Partial<Pick<Alias, "label" | "notes">>) => run(() => vault.save({ alias: a.address, set }));
    const check = () =>
        run(async () => {
            if (!account) throw new Error(`Sign in to ${a.account}@duck.com first.`);
            await vault.save({ alias: a.address, set: { active: await ddg.status(account.token, a.address) } });
        });

    return (
        <li>
            <Card className="grid grid-cols-1">
                <div className={ROW}>
                    <span className={`min-w-0 flex-1 truncate ${MONO}`} title={a.address}>
                        {a.address}
                    </span>
                    <CopyButton text={a.address} className={ROW_ICON} />
                </div>
                <input
                    aria-label={`Site of ${a.address}`}
                    placeholder="Site"
                    defaultValue={a.label}
                    onBlur={(e) => e.target.value !== a.label && save({ label: e.target.value.trim() })}
                    className={`truncate ${INLINE}`}
                />
                <textarea
                    aria-label={`Notes on ${a.address}`}
                    placeholder="Notes"
                    rows={1}
                    defaultValue={a.notes}
                    onBlur={(e) => e.target.value !== a.notes && save({ notes: e.target.value })}
                    className={`resize-none field-sizing-content ${INLINE}`}
                />
                <div className={`${ROW} text-muted`}>
                    <span className="min-w-0 flex-1 truncate">{many ? `${day(a.created)} · ${a.account}@duck.com` : day(a.created)}</span>
                    <Status active={a.active} busy={busy} onCheck={check} />
                    <IconButton label={`Write from ${a.address}`} aria-expanded={writing} className={`${ROW_ICON} ${writing ? "text-ink" : ""}`} onClick={() => setWriting(!writing)}>
                        <Mail size={16} aria-hidden />
                    </IconButton>
                </div>
                {writing && <Write from={a.address} inbox={account?.email} />}
                {error && <Notice className="mt-2">{error}</Notice>}
            </Card>
        </li>
    );
}

const TONE = { true: "bg-success-bg text-success", false: "bg-pending-bg text-pending", null: "bg-danger-bg text-danger" } as const;

// DuckDuckGo's last answer, as a tag; tapping it asks again.
function Status({ active, busy, onCheck }: { active: boolean | null; busy: boolean; onCheck: () => void }) {
    const status = statusText(active);
    return (
        <button
            onClick={onCheck}
            disabled={busy}
            aria-label={`${status}. Check again`}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${TONE[String(active) as keyof typeof TONE]}`}
        >
            <RefreshCw size={12} className={busy ? "motion-safe:animate-spin" : ""} aria-hidden />
            {status}
        </button>
    );
}
