import { useState } from "react";
import { replyAddress } from "../lib/compose.ts";
import type { Snapshot } from "../vault.ts";
import { Card, CopyButton, Field } from "./kit.tsx";

export function Compose({ snap }: { snap: Snapshot }) {
    const [to, setTo] = useState("");
    const [from, setFrom] = useState("");
    const result = to && from ? replyAddress(to, from) : null;
    const options = [
        ...snap.accounts.map((a) => `${a.body.username}@duck.com`),
        ...snap.aliases.map((a) => a.body.address),
    ];

    return (
        <Card className="grid gap-4">
            <p className="text-sm text-stone-600 dark:text-stone-400">
                Send a new email from a Duck address: write to the address below, and DuckDuckGo delivers it to your recipient from your Duck address.
            </p>
            <Field label="Recipient" type="email" placeholder="jane@example.com" value={to} onChange={(e) => setTo(e.target.value)} />
            <Field label="Send as" list="duck-addresses" placeholder="quiet-river@duck.com" value={from} onChange={(e) => setFrom(e.target.value)} />
            <datalist id="duck-addresses">
                {options.map((o) => (
                    <option key={o} value={o} />
                ))}
            </datalist>
            {to && from && !result && <p className="text-sm text-stone-500">Enter a valid recipient and Duck address.</p>}
            {result && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sea-50 p-3 dark:bg-sea-900/40">
                    <span className="font-mono text-sm break-all">{result}</span>
                    <CopyButton text={result} />
                </div>
            )}
        </Card>
    );
}
