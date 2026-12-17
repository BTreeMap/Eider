import { useEffect, useState } from "react";
import { api } from "../api.ts";
import * as session from "../session.ts";
import type { Vault } from "../vault.ts";
import { Button, Card, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

interface Credential {
    id: string;
    label: string;
    created_ms: number;
    revoked_ms: number | null;
}

export function Settings({ vault, onLock, onSignOut }: { vault: Vault; onLock: () => void; onSignOut: () => void }) {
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
        <div className="grid gap-4">
            <Card className="grid gap-3">
                <h2 className="text-lg font-medium tracking-tight">Passkeys</h2>
                {creds === null && <p className="text-sm text-muted">Loading…</p>}
                <ul className="divide-y divide-line">
                    {creds?.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <span>
                                <span className="block">{c.label}</span>
                                <span className="block text-sm text-muted">
                                    Added {new Date(c.created_ms).toLocaleDateString()}
                                    {c.revoked_ms !== null && ` · revoked ${new Date(c.revoked_ms).toLocaleDateString()}`}
                                </span>
                            </span>
                            {c.revoked_ms === null && active > 1 && (
                                <Button
                                    tone="quiet"
                                    disabled={busy}
                                    onClick={() => {
                                        if (!confirm(`Revoke "${c.label}"? It will no longer unlock Eider.`)) return;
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
                {error && <Notice>{error}</Notice>}
                <Button disabled={busy} onClick={() => run(async () => {
                    await session.addPasskey(vault.keys);
                    refresh();
                })}>
                    Add a passkey
                </Button>
                {active === 1 && (
                    <Notice tone="pending">
                        This is your only passkey. If you lose it, nobody can open this vault. Add one from a second provider.
                    </Notice>
                )}
            </Card>
            <Card className="flex flex-wrap gap-2">
                <Button tone="quiet" onClick={onLock}>Lock</Button>
                <Button tone="quiet" onClick={onSignOut}>Sign out</Button>
            </Card>
        </div>
    );
}
