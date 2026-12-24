import { useState } from "react";
import { Mail } from "lucide-react";
import { Button } from "#kit/Button.tsx";
import { CopyButton } from "#kit/Copy.tsx";
import { InPlace } from "#kit/InPlace.tsx";
import { Menu } from "#kit/Menu.tsx";
import { day } from "#kit/words.ts";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { statusText, type Alias } from "../lib/vault.ts";
import { isOn } from "../local.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasTile } from "./AliasTile.tsx";
import { nameOf } from "./names.ts";
import { useAction } from "./useAction.ts";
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
    const { error, question, items } = useAlias(vault, a, account);
    const [naming, noting] = [useAction(), useAction()];
    const [writing, setWriting] = useState(writeFirst);
    const site = useSynced<HTMLInputElement>(a.label);
    const notes = useSynced<HTMLTextAreaElement>(a.notes);
    const strict = isOn("sites");

    // Only edits made here are checked, synced value shows as it is.
    const saveSite = (field: HTMLInputElement) => {
        if (field.value === a.label) return naming.clear();
        void naming.run(async () => {
            const label = strict ? webAddress(field.value) : field.value.trim();
            if (label === null) throw new Error(NOT_WEB_ADDRESS);
            field.value = label;
            if (label !== a.label) await vault.save({ alias: a.address, set: { label } });
        });
    };

    return (
        <>
            <section className="group">
                <div className="head">
                    <div>
                        <AliasTile alias={a} large />
                        <div className="grow">
                            <h1 className="cut">{nameOf(a)}</h1>
                            <InPlace error={error}>{a.label && <span className="soft cut">{a.address}</span>}</InPlace>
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
                {question}
            </section>
            {writing && <Write from={a.address} inbox={account?.email} />}
            <section className="group">
                <div className="paper facts">
                    <label>
                        <span>Site</span>
                        <InPlace error={naming.error}>
                            <input
                                ref={site}
                                aria-label="Site"
                                defaultValue={a.label}
                                aria-invalid={Boolean(naming.error)}
                                onChange={naming.clear}
                                onBlur={(e) => saveSite(e.currentTarget)}
                                onKeyDown={(e) => {
                                    if (e.key === "Escape") e.currentTarget.value = a.label;
                                    if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
                                }}
                                autoCapitalize={strict ? "none" : undefined}
                                spellCheck={strict ? false : undefined}
                            />
                        </InPlace>
                    </label>
                    <label>
                        <span>Notes</span>
                        <InPlace error={noting.error}>
                            <textarea
                                ref={notes}
                                aria-label="Notes"
                                rows={2}
                                defaultValue={a.notes}
                                aria-invalid={Boolean(noting.error)}
                                onChange={noting.clear}
                                onBlur={({ target: { value } }) => value !== a.notes && noting.run(() => vault.save({ alias: a.address, set: { notes: value } }))}
                            />
                        </InPlace>
                    </label>
                </div>
                <p className="soft small">
                    {a.account}@duck.com, {day(a.created)}
                    {!a.active && <span className="warn">, {statusText(a.active)}</span>}
                </p>
            </section>
        </>
    );
}
