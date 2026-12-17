import { useState } from "react";
import { Sparkles } from "lucide-react";
import { ddg } from "../relay.ts";
import { duckAddress } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Button, Card, CopyButton, Field, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

export function Generate({ vault, snap, onAddAccount }: { vault: Vault; snap: Snapshot; onAddAccount: () => void }) {
    const accounts = snap.accounts.filter((a) => !a.body.archived);
    const [accountId, setAccountId] = useState<string>("");
    const [label, setLabel] = useState("");
    const [made, setMade] = useState<string | null>(null);
    const { busy, error, run } = useAction();
    const account = accounts.find((a) => a.id === accountId) ?? accounts[0];

    if (!account) {
        return (
            <Card className="grid gap-3">
                <h2 className="text-lg font-semibold">Add a Duck account first</h2>
                <p className="text-sm text-stone-600 dark:text-stone-400">Eider generates private addresses through your DuckDuckGo Email Protection accounts.</p>
                <Button onClick={onAddAccount}>Add account</Button>
            </Card>
        );
    }

    const generate = () =>
        run(async () => {
            const address = duckAddress(await ddg.generate(account.body.token));
            await vault.save(null, {
                type: "alias",
                address,
                account: account.id,
                created: Date.now(),
                label: label.trim(),
                notes: "",
                active: true,
                checked: Date.now(),
            });
            setMade(address);
            setLabel("");
        });

    return (
        <div className="grid gap-4">
            <Card className="grid gap-4">
                {accounts.length > 1 && (
                    <label className="grid gap-1.5">
                        <span className="text-sm font-medium">Account</span>
                        <select
                            className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 dark:border-stone-700 dark:bg-stone-900"
                            value={account.id}
                            onChange={(e) => setAccountId(e.target.value)}
                        >
                            {accounts.map((a) => (
                                <option key={a.id} value={a.id}>
                                    {a.body.label || a.body.username}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <Field label="Where will you use it?" placeholder="e.g. github.com" value={label} onChange={(e) => setLabel(e.target.value)} />
                {error && <Notice>{error}</Notice>}
                <Button onClick={generate} disabled={busy}>
                    <Sparkles size={18} aria-hidden />
                    {busy ? "Generating…" : "Generate private address"}
                </Button>
                {made && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sea-50 p-3 dark:bg-sea-900/40">
                        <span className="font-mono break-all">{made}</span>
                        <CopyButton text={made} />
                    </div>
                )}
            </Card>
            {snap.aliases.length > 0 && (
                <Card>
                    <h2 className="mb-2 text-sm font-medium text-stone-500">Recent</h2>
                    <ul className="divide-y divide-stone-200 dark:divide-stone-800">
                        {snap.aliases.slice(0, 5).map((a) => (
                            <li key={a.id} className="flex items-center justify-between gap-2 py-2">
                                <span className="min-w-0">
                                    <span className="block truncate font-mono text-sm">{a.body.address}</span>
                                    {a.body.label && <span className="block truncate text-sm text-stone-500">{a.body.label}</span>}
                                </span>
                                <CopyButton text={a.body.address} />
                            </li>
                        ))}
                    </ul>
                </Card>
            )}
        </div>
    );
}
