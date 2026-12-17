import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { ddg } from "../relay.ts";
import { matches, type Account, type Alias, type Entry } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Button, Card, CopyButton, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

const STEP = 100;

export function Aliases({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    const [query, setQuery] = useState("");
    const [shown, setShown] = useState(STEP);
    const accounts = new Map(snap.accounts.map((a) => [a.id, a.body]));
    const hits = snap.aliases.filter((a) => matches(a.body, accounts.get(a.body.account), query));

    return (
        <div className="grid gap-4">
            <input
                type="search"
                aria-label="Search aliases"
                placeholder={`Search ${snap.aliases.length} aliases`}
                className="min-h-11 rounded-lg border border-stone-300 bg-white px-3 dark:border-stone-700 dark:bg-stone-900"
                value={query}
                onChange={(e) => {
                    setQuery(e.target.value);
                    setShown(STEP);
                }}
            />
            {hits.length === 0 && <p className="text-center text-sm text-stone-500">{snap.aliases.length ? "No matches." : "No aliases yet."}</p>}
            <ul className="grid gap-3">
                {hits.slice(0, shown).map((a) => (
                    <AliasRow key={a.id} vault={vault} alias={a} account={accounts.get(a.body.account)} />
                ))}
            </ul>
            {hits.length > shown && (
                <Button tone="quiet" onClick={() => setShown(shown + STEP)}>
                    Show more ({hits.length - shown} left)
                </Button>
            )}
        </div>
    );
}

function AliasRow({ vault, alias, account }: { vault: Vault; alias: Entry<Alias>; account: Account | undefined }) {
    const a = alias.body;
    const { busy, error, run } = useAction();
    const save = (patch: Partial<Alias>) => run(async () => void (await vault.save(alias.id, { ...a, ...patch })));
    const check = () =>
        run(async () => {
            if (!account) throw new Error("The account for this alias is missing.");
            await vault.save(alias.id, { ...a, active: await ddg.status(account.token, a.address), checked: Date.now() });
        });
    const status = a.active === null ? "Not owned by this account" : a.active ? "Active" : "Deactivated";

    return (
        <li>
            <Card className="grid gap-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono break-all">{a.address}</span>
                    <CopyButton text={a.address} />
                </div>
                <input
                    aria-label={`Label for ${a.address}`}
                    placeholder="Label"
                    defaultValue={a.label}
                    onBlur={(e) => e.target.value !== a.label && save({ label: e.target.value.trim() })}
                    className="rounded-md bg-transparent px-1 text-sm outline-none focus:bg-stone-100 dark:focus:bg-stone-800"
                />
                <textarea
                    aria-label={`Notes for ${a.address}`}
                    placeholder="Notes"
                    rows={1}
                    defaultValue={a.notes}
                    onBlur={(e) => e.target.value !== a.notes && save({ notes: e.target.value })}
                    className="resize-y rounded-md bg-transparent px-1 text-sm outline-none focus:bg-stone-100 dark:focus:bg-stone-800"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-stone-500">
                    <span>
                        {account?.label || account?.username || "Unknown account"} · {new Date(a.created).toLocaleDateString()} · {status}
                    </span>
                    <Button tone="quiet" onClick={check} disabled={busy} aria-label={`Check status of ${a.address}`}>
                        <RefreshCw size={16} aria-hidden /> Check
                    </Button>
                </div>
                {error && <Notice>{error}</Notice>}
            </Card>
        </li>
    );
}
