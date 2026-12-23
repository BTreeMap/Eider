import { useId, useState } from "react";
import { Mail } from "lucide-react";
import { Button } from "#kit/Button.tsx";
import { CopyButton } from "#kit/Copy.tsx";
import { Menu } from "#kit/Menu.tsx";
import { Note } from "#kit/Note.tsx";
import { day } from "#kit/words.ts";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { MAX, statusText, type Alias } from "../lib/vault.ts";
import { isOn } from "../local.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasTile } from "./AliasTile.tsx";
import { nameOf } from "./names.ts";
import { useAlias } from "./useAlias.tsx";
import { useSynced } from "./useSynced.ts";
import type { View } from "./view.ts";
import { Write } from "./Write.tsx";

export function AliasPage({ vault, snap, view }: { vault: Vault; snap: Snapshot; view: Extract<View, { page: "alias" }> }) {
    const alias = snap.aliases.find((a) => a.address === view.address);
    return alias && <Loaded vault={vault} snap={snap} alias={alias} writeFirst={view.writing ?? false} />;
}

function Loaded({ vault, snap, alias: a, writeFirst }: { vault: Vault; snap: Snapshot; alias: Alias; writeFirst: boolean }) {
    const account = snap.accounts.get(a.account);
    const { busy, error, question, save, items } = useAlias(vault, a, account);
    const [writing, setWriting] = useState(writeFirst);
    const [badSite, setBadSite] = useState(false);
    const site = useSynced<HTMLInputElement>(a.label);
    const notes = useSynced<HTMLTextAreaElement>(a.notes);
    const siteNote = useId();
    const strict = isOn("sites");

    // Only an edit made here is checked. A site synced from elsewhere shows as it is.
    const saveSite = (field: HTMLInputElement) => {
        if (field.value === a.label) return setBadSite(false);
        const next = strict ? webAddress(field.value) : field.value.trim();
        if (next === null) return setBadSite(true);
        field.value = next;
        if (next !== a.label) void save({ label: next });
    };

    return (
        <>
            <section className="group">
                <div className="head">
                    <div>
                        <AliasTile alias={a} large />
                        <div className="grow">
                            <h1 className="cut">{nameOf(a)}</h1>
                            {a.label && <p className="soft cut">{a.address}</p>}
                        </div>
                    </div>
                    <div className="line">
                        <CopyButton text={a.address} kind={writing ? "" : "main"}>
                            Copy
                        </CopyButton>
                        <Button icon={Mail} aria-expanded={writing} onClick={() => setWriting(!writing)}>
                            Write
                        </Button>
                        <Menu ring>{items}</Menu>
                    </div>
                </div>
                {error && <Note>{error}</Note>}
                {question}
            </section>
            {writing && <Write from={a.address} inbox={account?.email} />}
            <section className="group" aria-busy={busy}>
                <div className="paper facts">
                    <label>
                        <span>Site</span>
                        <input
                            ref={site}
                            aria-label="Site"
                            maxLength={MAX.label}
                            defaultValue={a.label}
                            aria-invalid={badSite || undefined}
                            aria-describedby={badSite ? siteNote : undefined}
                            onChange={() => setBadSite(false)}
                            onBlur={(e) => saveSite(e.currentTarget)}
                            onKeyDown={(e) => {
                                if (e.key === "Escape") e.currentTarget.value = a.label;
                                if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
                            }}
                            autoCapitalize={strict ? "none" : undefined}
                            spellCheck={strict ? false : undefined}
                        />
                    </label>
                    <label>
                        <span>Notes</span>
                        <textarea ref={notes} aria-label="Notes" rows={2} maxLength={MAX.notes} defaultValue={a.notes} onBlur={(e) => e.target.value !== a.notes && save({ notes: e.target.value })} />
                    </label>
                </div>
                {badSite && <Note id={siteNote}>{NOT_WEB_ADDRESS}</Note>}
                <p className="soft small">
                    {a.account}@duck.com, {day(a.created)}
                    {!a.active && <span className="warn">, {statusText(a.active)}</span>}
                </p>
            </section>
        </>
    );
}
