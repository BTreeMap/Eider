import { useState } from "react";
import { ddg } from "../relay.ts";
import type { Account, Entry } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Button, Card, Field, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

type Step = { kind: "closed" } | { kind: "username" } | { kind: "otp"; username: string } | { kind: "token" };

export function Accounts({ vault, snap, adding }: { vault: Vault; snap: Snapshot; adding: boolean }) {
    const [step, setStep] = useState<Step>(adding ? { kind: "username" } : { kind: "closed" });
    const [username, setUsername] = useState("");
    const [secret, setSecret] = useState("");
    const { busy, error, run } = useAction();

    const store = (account: Omit<Account, "type" | "archived" | "label">) =>
        vault.save(null, { type: "account", archived: false, label: account.username, ...account });

    const reset = () => {
        setStep({ kind: "closed" });
        setUsername("");
        setSecret("");
    };

    const name = username.trim().toLowerCase().replace(/@duck\.com$/, "");

    return (
        <div className="grid gap-4">
            {snap.accounts.map((a) => (
                <AccountRow key={a.id} vault={vault} account={a} aliases={snap.aliases.filter((x) => x.body.account === a.id).length} />
            ))}
            {step.kind === "closed" && <Button onClick={() => setStep({ kind: "username" })}>Add Duck account</Button>}
            {step.kind !== "closed" && (
                <Card className="grid gap-4">
                    <h2 className="text-lg font-semibold">Add Duck account</h2>
                    {(step.kind === "username" || step.kind === "token") && (
                        <Field label="Duck address" placeholder="you@duck.com" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
                    )}
                    {step.kind === "otp" && (
                        <Field
                            label="One-time passphrase"
                            hint={`DuckDuckGo emailed it to the inbox behind ${step.username}@duck.com.`}
                            value={secret}
                            onChange={(e) => setSecret(e.target.value)}
                            autoComplete="one-time-code"
                        />
                    )}
                    {step.kind === "token" && (
                        <Field label="Access token" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" type="password" />
                    )}
                    {error && <Notice>{error}</Notice>}
                    <div className="flex flex-wrap gap-2">
                        {step.kind === "username" && (
                            <>
                                <Button disabled={busy || !name} onClick={() => run(async () => {
                                    await ddg.loginLink(name);
                                    setStep({ kind: "otp", username: name });
                                })}>
                                    Email me a passphrase
                                </Button>
                                <Button tone="quiet" onClick={() => setStep({ kind: "token" })}>Use an access token</Button>
                            </>
                        )}
                        {step.kind === "otp" && (
                            <Button disabled={busy || !secret.trim()} onClick={() => run(async () => {
                                const a = await ddg.login(step.username, secret);
                                await store({ username: a.username || step.username, token: a.access_token, email: a.email });
                                reset();
                            })}>
                                Add account
                            </Button>
                        )}
                        {step.kind === "token" && (
                            <Button disabled={busy || !name || !secret.trim()} onClick={() => run(async () => {
                                await store({ username: name, token: secret.trim(), email: "" });
                                reset();
                            })}>
                                Add account
                            </Button>
                        )}
                        <Button tone="quiet" onClick={reset}>Cancel</Button>
                    </div>
                </Card>
            )}
        </div>
    );
}

function AccountRow({ vault, account, aliases }: { vault: Vault; account: Entry<Account>; aliases: number }) {
    const a = account.body;
    const { busy, error, run } = useAction();
    return (
        <Card className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-mono">{a.username}@duck.com</span>
                <span className="text-sm text-stone-500">
                    {aliases} aliases{a.archived ? " · archived" : ""}
                </span>
            </div>
            {a.email && <span className="text-sm text-stone-500">Forwards to {a.email}</span>}
            <input
                aria-label={`Label for ${a.username}`}
                placeholder="Label"
                defaultValue={a.label}
                onBlur={(e) => e.target.value !== a.label && run(async () => void (await vault.save(account.id, { ...a, label: e.target.value.trim() })))}
                className="rounded-md bg-transparent px-1 text-sm outline-none focus:bg-stone-100 dark:focus:bg-stone-800"
            />
            {error && <Notice>{error}</Notice>}
            <Button tone="quiet" disabled={busy} onClick={() => run(async () => void (await vault.save(account.id, { ...a, archived: !a.archived })))}>
                {a.archived ? "Unarchive" : "Archive"}
            </Button>
        </Card>
    );
}
