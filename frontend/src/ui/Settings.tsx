import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../api.ts";
import { kept } from "../idb.ts";
import { aliasesCsv } from "../lib/export.ts";
import { forget, isOn, recall, remember, setOn, type Switch as Pref } from "../local.ts";
import * as session from "../session.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { day } from "./format.ts";
import { Button, Card, Notice, Switch } from "./kit.tsx";
import { useConfirm } from "./useConfirm.tsx";
import { FOCUS, INLINE, ROW, ROW_ACTION, TITLE } from "./style.ts";
import { useAction } from "./useAction.ts";

const MAX_LABEL = 64; // MAX_LABEL_LEN in src/api/auth.rs

interface Credential {
    id: string;
    label: string;
    created_ms: number;
    revoked_ms: number | null;
}

export function Settings({ vault, snap, onLock }: { vault: Vault; snap: Snapshot; onLock: () => void }) {
    const [creds, setCreds] = useState<Credential[] | null>(null);
    const [version, setVersion] = useState(0);
    const { busy, error, run } = useAction();
    const [dialog, confirm] = useConfirm();

    useEffect(() => {
        let live = true;
        api<Credential[]>("GET", "/credentials").then((c) => live && setCreds(c), () => live && setCreds([]));
        return () => {
            live = false;
        };
    }, [version]);

    const refresh = () => setVersion((v) => v + 1);
    const active = creds?.filter((c) => c.revoked_ms === null).length ?? 0;

    return (
        <div className="grid grid-cols-1 gap-4">
            <Card className="grid grid-cols-1 gap-4">
                <h2 className={TITLE}>Passkeys</h2>
                {creds === null && <p className="text-muted">Loading…</p>}
                <ul className="-my-1 divide-y divide-line">
                    {creds?.map((c) => (
                        <li key={c.id} className="grid grid-cols-1 py-1">
                            <div className={ROW}>
                                {c.revoked_ms === null ? (
                                    <input
                                        aria-label={`Name of passkey ${c.label}`}
                                        placeholder="Name"
                                        defaultValue={c.label}
                                        maxLength={MAX_LABEL}
                                        onBlur={(e) => {
                                            const label = e.target.value.trim();
                                            if (!label) e.target.value = c.label;
                                            else if (label !== c.label)
                                                void run(async () => {
                                                    await session.renamePasskey(c.id, label);
                                                    refresh();
                                                });
                                        }}
                                        className={`flex-1 truncate ${INLINE}`}
                                    />
                                ) : (
                                    <span className="min-w-0 flex-1 truncate text-muted">{c.label}</span>
                                )}
                                {c.revoked_ms === null && active > 1 && (
                                    <Button
                                        tone="quiet"
                                        disabled={busy}
                                        className={ROW_ACTION}
                                        onClick={async () => {
                                            if (!(await confirm({ title: `Revoke "${c.label}"?`, body: "It won't unlock your vault anymore.", action: "Revoke", danger: true }))) return;
                                            void run(async () => {
                                                await session.revokePasskey(vault.keys, c.id);
                                                refresh();
                                            });
                                        }}
                                    >
                                        Revoke
                                    </Button>
                                )}
                            </div>
                            <p className={`${ROW} text-muted`}>
                                <span className="truncate">{c.revoked_ms === null ? `Added ${day(c.created_ms)}` : `Revoked ${day(c.revoked_ms)}`}</span>
                            </p>
                        </li>
                    ))}
                </ul>
                {active === 1 && (
                    <Notice tone="pending">
                        This is your only passkey. Add one from another provider in case you lose it.
                    </Notice>
                )}
                {error && <Notice>{error}</Notice>}
                <Button disabled={busy} onClick={() => run(async () => {
                    await session.addPasskey(vault.keys);
                    refresh();
                })}>
                    Add a passkey
                </Button>
            </Card>
            <Device vault={vault} snap={snap} />
            <Card className="grid grid-cols-1 gap-4">
                <h2 className={TITLE}>Export</h2>
                <p className="text-muted">Save all your aliases to a file you can open without a passkey.</p>
                <Button onClick={() => download(`eider-aliases-${localDate()}.csv`, aliasesCsv(vault.getSnapshot().aliases))}>Download aliases</Button>
            </Card>
            <div className="flex justify-center">
                <Button tone="quiet" onClick={onLock}>Lock</Button>
            </div>
            {dialog}
        </div>
    );
}

// Choices for this browser only: another device keeps its own.
function Device({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    const [prefs, setPrefs] = useState({ stay: isOn("stay"), prompt: isOn("prompt"), sites: isOn("sites"), archive: isOn("archive") });
    const pinKey = `pin.${vault.keys.userId}`;
    const [pin, setPin] = useState(() => recall(pinKey) ?? "");
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    const pick = useId();
    const toggle = (pref: Pref, on: boolean) => {
        setOn(pref, on);
        setPrefs({ ...prefs, [pref]: on });
        if (pref === "stay") void (on ? kept.put(vault.keys) : Promise.all([kept.clear(), vault.forget()]));
    };

    return (
        <Card className="grid grid-cols-1 gap-4">
            <h2 className={TITLE}>This device</h2>
            <ul className="-my-1 divide-y divide-line">
                <Setting label="Stay unlocked" hint="Reloading or reopening Eider won't ask for a passkey until you lock." on={prefs.stay} onChange={(on) => toggle("stay", on)} />
                <Setting label="Ask for a passkey when Eider opens" hint="Saves you a tap on Unlock." on={prefs.prompt} onChange={(on) => toggle("prompt", on)} />
                <Setting label="Limit sites to web addresses" hint="Pasted links shorten to their address, like github.com." on={prefs.sites} onChange={(on) => toggle("sites", on)} />
                <Setting label="Ask before archiving" hint="Shows what archiving changes before it happens." on={prefs.archive} onChange={(on) => toggle("archive", on)} />
                {accounts.length > 1 && (
                    <li className="grid grid-cols-1 py-1">
                        <div className={ROW}>
                            <label htmlFor={pick} className="min-w-0 flex-1 truncate">
                                Default account
                            </label>
                            <span className="relative -mr-2 flex min-w-0">
                                <select
                                    id={pick}
                                    aria-describedby={`${pick}-hint`}
                                    value={pin}
                                    onChange={(e) => {
                                        setPin(e.target.value);
                                        if (e.target.value) remember(pinKey, e.target.value);
                                        else forget(pinKey);
                                    }}
                                    className={`min-h-9 min-w-0 appearance-none truncate rounded-md bg-transparent py-1.5 pr-7 pl-2 text-right text-muted [text-align-last:right] transition-colors hover:bg-white/5 hover:text-ink ${FOCUS}`}
                                >
                                    <option value="">Last used here</option>
                                    {accounts.map((a) => (
                                        <option key={a.username} value={a.username}>
                                            {a.username}@duck.com
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown size={16} className="pointer-events-none absolute top-1/2 right-1 -translate-y-1/2 text-muted" aria-hidden />
                            </span>
                        </div>
                        <p id={`${pick}-hint`} className="pb-2 text-muted">
                            New aliases come from this account.
                        </p>
                    </li>
                )}
            </ul>
        </Card>
    );
}

function Setting({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (on: boolean) => void }) {
    const id = useId();
    return (
        <li className="grid grid-cols-1 py-1">
            <div className={ROW}>
                <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                    {label}
                </label>
                <Switch id={id} on={on} onChange={onChange} aria-describedby={`${id}-hint`} />
            </div>
            <p id={`${id}-hint`} className="pb-2 text-muted">
                {hint}
            </p>
        </li>
    );
}

function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); // Safari reads the URL after click returns
}

function localDate() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
