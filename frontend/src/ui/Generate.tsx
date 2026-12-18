import { useState } from "react";
import { Plus } from "lucide-react";
import { ddg } from "../relay.ts";
import { address, type Username } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Address, Button, Card, CopyButton, Field, Notice } from "./kit.tsx";
import { INPUT } from "./style.ts";
import { useAction } from "./useAction.ts";

export function Generate({ vault, snap, onAddAccount }: { vault: Vault; snap: Snapshot; onAddAccount: () => void }) {
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    const [picked, setPicked] = useState<Username | null>(null);
    const [label, setLabel] = useState("");
    const [made, setMade] = useState<string | null>(null);
    const { busy, error, run } = useAction();
    const account = accounts.find((a) => a.username === picked) ?? accounts[0];

    if (!account) {
        return (
            <Card className="grid grid-cols-1 gap-3">
                <h2 className="text-lg font-medium tracking-tight">No Duck account yet</h2>
                <p className="text-sm text-muted">Eider creates aliases through your Duck accounts.</p>
                <Button onClick={onAddAccount}>Sign in to a Duck account</Button>
            </Card>
        );
    }

    const generate = () =>
        run(async () => {
            const raw = await ddg.generate(account.token);
            const fresh = address(raw);
            if (!fresh) throw new Error(`DuckDuckGo returned an unexpected address: ${raw}`);
            await vault.save({
                type: "alias",
                address: fresh,
                account: account.username,
                created: Date.now(),
                label: label.trim(),
                notes: "",
                active: true,
            });
            setMade(fresh);
            setLabel("");
        });

    return (
        <div className="grid grid-cols-1 gap-4">
            <Card className="grid grid-cols-1 gap-4">
                {accounts.length > 1 && (
                    <label className="grid grid-cols-1 gap-1.5">
                        <span className="text-sm font-medium">Duck account</span>
                        <select
                            className={INPUT}
                            value={account.username}
                            onChange={(e) => setPicked(e.target.value as Username)}
                        >
                            {accounts.map((a) => (
                                <option key={a.username} value={a.username}>
                                    {a.label || a.username}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <Field label="Used for" placeholder="e.g. github.com" value={label} onChange={(e) => setLabel(e.target.value)} />
                {error && <Notice>{error}</Notice>}
                <Button onClick={generate} disabled={busy}>
                    <Plus size={18} aria-hidden />
                    {busy ? "Creating…" : "New alias"}
                </Button>
                {made && <Address value={made} fresh />}
            </Card>
            {snap.aliases.length > 0 && (
                <Card>
                    <h2 className="mb-2 text-sm font-medium text-muted">Recent</h2>
                    <ul className="divide-y divide-line">
                        {snap.aliases.slice(0, 5).map((a) => (
                            <li key={a.address} className="flex items-center gap-2 py-1.5">
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-mono text-sm">{a.address}</span>
                                    {a.label && <span className="block truncate text-sm text-muted">{a.label}</span>}
                                </span>
                                <CopyButton text={a.address} />
                            </li>
                        ))}
                    </ul>
                </Card>
            )}
        </div>
    );
}
