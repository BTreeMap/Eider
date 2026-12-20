import { memo, useId, useMemo, useState } from "react";
import { Archive, ArchiveRestore, LoaderCircle, Mail, Power } from "lucide-react";
import { isOn } from "../local.ts";
import { ddg } from "../relay.ts";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { MAX, searcher, statusText, type Account, type Alias } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { day } from "./format.ts";
import { Button, Card, CopyButton, Disclosure, IconButton, Notice } from "./kit.tsx";
import { useConfirm } from "./useConfirm.tsx";
import { INLINE, INPUT, MONO, ROW, ROW_ICON } from "./style.ts";
import { Write } from "./Write.tsx";
import { useAction } from "./useAction.ts";
import { useSynced } from "./useSynced.ts";

const STEP = 100;

export function Aliases({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    const [query, setQuery] = useState("");
    const [search] = useState(searcher);
    const hits = useMemo(() => search(snap.aliases, query), [search, snap.aliases, query]);
    const [live, tucked] = useMemo(() => {
        const split: [Alias[], Alias[]] = [[], []];
        for (const a of hits) split[a.archived ? 1 : 0].push(a);
        return split;
    }, [hits]);
    const list = (aliases: Alias[]) => <AliasList vault={vault} snap={snap} aliases={aliases} />;

    return (
        <div className="grid grid-cols-1 gap-4">
            <input
                type="search"
                aria-label="Search aliases"
                placeholder={`Search ${snap.aliases.length} aliases`}
                className={INPUT}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
            />
            {hits.length === 0 && <p className="py-2 text-center text-muted">{snap.aliases.length ? "No matches" : "No aliases yet"}</p>}
            {list(live)}
            {tucked.length > 0 && (
                <Disclosure label={`${tucked.length} archived`} initiallyOpen={live.length === 0}>
                    <p className="text-center text-muted">Archived aliases still forward mail.</p>
                    {list(tucked)}
                </Disclosure>
            )}
        </div>
    );
}

// Rows keep their place by address across searches, and a row redraws only when its alias or account changed.
function AliasList({ vault, snap, aliases }: { vault: Vault; snap: Snapshot; aliases: Alias[] }) {
    const [shown, setShown] = useState(STEP);
    // With one Duck account, naming it on every alias is noise.
    const many = snap.accounts.size > 1;
    if (!aliases.length) return null;
    return (
        <>
            <ul className="grid grid-cols-1 gap-3">
                {aliases.slice(0, shown).map((a) => (
                    <AliasRow key={a.address} vault={vault} alias={a} account={snap.accounts.get(a.account)} many={many} />
                ))}
            </ul>
            {aliases.length > shown && (
                <div className="flex justify-center">
                    <Button tone="quiet" onClick={() => setShown(shown + STEP)}>
                        Show {Math.min(STEP, aliases.length - shown)} more
                    </Button>
                </div>
            )}
        </>
    );
}

const AliasRow = memo(function AliasRow({ vault, alias: a, account, many }: { vault: Vault; alias: Alias; account: Account | undefined; many: boolean }) {
    const { busy, error, run } = useAction();
    const site = useSynced<HTMLInputElement>(a.label);
    const notes = useSynced<HTMLTextAreaElement>(a.notes);
    const [dialog, confirm] = useConfirm();
    const [writing, setWriting] = useState(false);
    const [badSite, setBadSite] = useState(false);
    const siteNote = useId();
    const strict = isOn("sites");
    const save = (set: Partial<Pick<Alias, "label" | "notes" | "archived">>) => run(() => vault.save({ alias: a.address, set }));
    const meta = many ? `${day(a.created)} · ${a.account}@duck.com` : day(a.created);
    const archive = async () => {
        const ask = { title: `Archive ${a.address}?`, body: "It moves below your list and keeps forwarding mail. You can unarchive it any time.", action: "Archive", skip: "archive" } as const;
        if (a.archived || (await confirm(ask))) save({ archived: !a.archived });
    };
    // Deactivating stops mail, so it always asks; reactivating only brings mail back.
    const forwarding = async () => {
        const ask = { title: `Deactivate ${a.address}?`, body: "DuckDuckGo stops forwarding mail sent to it. You can reactivate it here any time.", action: "Deactivate", danger: true };
        if (a.active && !(await confirm(ask))) return;
        run(async () => {
            if (!account) throw new Error(`Sign in to ${a.account}@duck.com first.`);
            await vault.save({ alias: a.address, set: { active: await ddg.setActive(account.token, a.address, !a.active) } });
        });
    };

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
                    ref={site}
                    aria-label={`Site of ${a.address}`}
                    placeholder="Site"
                    maxLength={MAX.label}
                    defaultValue={a.label}
                    aria-invalid={badSite || undefined}
                    aria-describedby={badSite ? siteNote : undefined}
                    onChange={() => setBadSite(false)}
                    onKeyDown={(e) => {
                        if (e.key !== "Escape") return;
                        e.currentTarget.value = a.label;
                        e.currentTarget.blur();
                    }}
                    // Only an edit made here is checked; a site synced from elsewhere shows as it is.
                    onBlur={(e) => {
                        if (e.target.value === a.label) return setBadSite(false);
                        const site = strict ? webAddress(e.target.value) : e.target.value.trim();
                        if (site === null) return setBadSite(true);
                        e.target.value = site;
                        if (site !== a.label) save({ label: site });
                    }}
                    autoCapitalize={strict ? "none" : undefined}
                    spellCheck={strict ? false : undefined}
                    className={`truncate ${INLINE}`}
                />
                {badSite && (
                    <p id={siteNote} className="text-danger">
                        {NOT_WEB_ADDRESS}
                    </p>
                )}
                <textarea
                    ref={notes}
                    aria-label={`Notes on ${a.address}`}
                    placeholder="Notes"
                    rows={1}
                    maxLength={MAX.notes}
                    defaultValue={a.notes}
                    onBlur={(e) => e.target.value !== a.notes && save({ notes: e.target.value })}
                    className={`resize-none field-sizing-content ${INLINE}`}
                />
                <div className={`${ROW} text-muted`}>
                    <span className="min-w-0 flex-1 truncate" title={meta}>
                        {meta}
                    </span>
                    <Status active={a.active} />
                    <IconButton label={`Write from ${a.address}`} aria-expanded={writing} className={writing ? "text-ink" : ""} onClick={() => setWriting(!writing)}>
                        <Mail size={16} aria-hidden />
                    </IconButton>
                    {a.active !== null && (
                        <IconButton label={a.active ? `Deactivate ${a.address}` : `Reactivate ${a.address}`} title={a.active ? "Deactivate" : "Reactivate"} disabled={busy} onClick={() => void forwarding()}>
                            {busy ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden /> : <Power size={16} aria-hidden />}
                        </IconButton>
                    )}
                    <IconButton label={a.archived ? `Unarchive ${a.address}` : `Archive ${a.address}`} title={a.archived ? "Unarchive" : "Archive"} disabled={busy} className={ROW_ICON} onClick={() => void archive()}>
                        {a.archived ? <ArchiveRestore size={16} aria-hidden /> : <Archive size={16} aria-hidden />}
                    </IconButton>
                </div>
                {writing && <Write from={a.address} inbox={account?.email} />}
                {error && <Notice className="mt-2">{error}</Notice>}
                {dialog}
            </Card>
        </li>
    );
});

const TONE = { true: "bg-success-bg text-success", false: "bg-pending-bg text-pending", null: "bg-danger-bg text-danger" } as const;

// DuckDuckGo's last answer. It updates whenever this alias is deactivated or reactivated.
function Status({ active }: { active: boolean | null }) {
    return <span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${TONE[String(active) as keyof typeof TONE]}`}>{statusText(active)}</span>;
}
