import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { aliasesCsv } from "../lib/export.ts";
import * as session from "../session.ts";
import type { Vault } from "../vault.ts";
import { day } from "./format.ts";
import { Button, Card, Notice } from "./kit.tsx";
import { INLINE, ROW, ROW_ACTION, TITLE } from "./style.ts";
import { useAction } from "./useAction.ts";

const MAX_LABEL = 64; // MAX_LABEL_LEN in src/api/auth.rs

interface Credential {
    id: string;
    label: string;
    created_ms: number;
    revoked_ms: number | null;
}

export function Settings({ vault, onLock }: { vault: Vault; onLock: () => void }) {
    const [creds, setCreds] = useState<Credential[] | null>(null);
    const [version, setVersion] = useState(0);
    const { busy, error, run } = useAction();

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
            <Card className="grid grid-cols-1 gap-3">
                <h2 className={TITLE}>Passkeys</h2>
                {creds === null && <p className="text-muted">Loading…</p>}
                <ul className="divide-y divide-line">
                    {creds?.map((c) => (
                        <li key={c.id} className="flex items-center gap-2 py-2">
                            <span className="grid min-w-0 flex-1 grid-cols-1">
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
                                        className={`truncate ${INLINE}`}
                                    />
                                ) : (
                                    <span className={`${ROW} text-muted`}>
                                        <span className="truncate">{c.label}</span>
                                    </span>
                                )}
                                <span className="truncate text-muted">
                                    {c.revoked_ms === null ? `Added ${day(c.created_ms)}` : `Revoked ${day(c.revoked_ms)}`}
                                </span>
                            </span>
                            {c.revoked_ms === null && active > 1 && (
                                <Button
                                    tone="quiet"
                                    disabled={busy}
                                    className={ROW_ACTION}
                                    onClick={() => {
                                        if (!confirm(`Revoke "${c.label}"? It will no longer unlock this vault.`)) return;
                                        void run(async () => {
                                            await session.revokePasskey(vault.keys, c.id);
                                            refresh();
                                        });
                                    }}
                                >
                                    Revoke
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
                {active === 1 && (
                    <Notice tone="pending">
                        This is your only passkey. If you lose it, nobody can open this vault. Add one from another provider.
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
            <Card className="grid grid-cols-1 gap-3">
                <h2 className={TITLE}>Export</h2>
                <p className="text-muted">A CSV file of all your aliases, in case you lose your passkeys. It isn't encrypted and leaves out access tokens.</p>
                <Button onClick={() => download(`eider-aliases-${localDate()}.csv`, aliasesCsv(vault.getSnapshot().aliases))}>Download aliases</Button>
            </Card>
            <div className="flex justify-center">
                <Button tone="quiet" onClick={onLock}>Lock</Button>
            </div>
        </div>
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
