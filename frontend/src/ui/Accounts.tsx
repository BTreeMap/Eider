import { useState } from "react";
import { ddg } from "../relay.ts";
import { signedIn, username, type Account, type Username } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Button, Card, Field, Notice } from "./kit.tsx";
import { useAction } from "./useAction.ts";

type Step = { kind: "closed" } | { kind: "username" } | { kind: "otp"; username: Username } | { kind: "token" };

export function Accounts({ vault, snap, adding }: { vault: Vault; snap: Snapshot; adding: boolean }) {
    const [step, setStep] = useState<Step>(adding ? { kind: "username" } : { kind: "closed" });
    const [input, setInput] = useState("");
    const [secret, setSecret] = useState("");
    const { busy, error, run } = useAction();

    const name = username(input);
    const known = name !== null && snap.accounts.has(name);
    const title = known ? `Sign in to ${name}@duck.com again` : "Add Duck account";

    // A known username keeps its label and archive flag and gets the new credentials.
    const store = (fresh: Pick<Account, "username" | "token" | "email">) => vault.save(signedIn(snap.accounts.get(fresh.username), fresh));

    const open = (u = "") => {
        setInput(u);
        setSecret("");
        setStep({ kind: "username" });
    };
    const reset = () => {
        setStep({ kind: "closed" });
        setInput("");
        setSecret("");
    };

    return (
        <div className="grid gap-4">
            {[...snap.accounts.values()].map((a) => (
                <AccountRow
                    key={a.username}
                    vault={vault}
                    account={a}
                    aliases={snap.aliases.filter((x) => x.account === a.username).length}
                    onSignIn={() => open(a.username)}
                />
            ))}
            {step.kind === "closed" && <Button onClick={() => open()}>Add Duck account</Button>}
            {step.kind !== "closed" && (
                <Card className="grid gap-4">
                    <h2 className="text-lg font-medium tracking-tight">{title}</h2>
                    {(step.kind === "username" || step.kind === "token") && (
                        <Field label="Duck address" placeholder="you@duck.com" value={input} onChange={(e) => setInput(e.target.value)} autoComplete="off" />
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
                                    await ddg.loginLink(name!);
                                    setStep({ kind: "otp", username: name! });
                                })}>
                                    Email me a passphrase
                                </Button>
                                <Button tone="quiet" onClick={() => setStep({ kind: "token" })}>Use an access token</Button>
                            </>
                        )}
                        {step.kind === "otp" && (
                            <Button disabled={busy || !secret.trim()} onClick={() => run(async () => {
                                const a = await ddg.login(step.username, secret);
                                await store({ username: username(a.username) ?? step.username, token: a.access_token, email: a.email });
                                reset();
                            })}>
                                {known ? "Sign in" : "Add account"}
                            </Button>
                        )}
                        {step.kind === "token" && (
                            <Button disabled={busy || !name || !secret.trim()} onClick={() => run(async () => {
                                await store({ username: name!, token: secret.trim(), email: snap.accounts.get(name!)?.email ?? "" });
                                reset();
                            })}>
                                {known ? "Sign in" : "Add account"}
                            </Button>
                        )}
                        <Button tone="quiet" onClick={reset}>Cancel</Button>
                    </div>
                </Card>
            )}
        </div>
    );
}

function AccountRow({ vault, account: a, aliases, onSignIn }: { vault: Vault; account: Account; aliases: number; onSignIn: () => void }) {
    const { busy, error, run } = useAction();
    return (
        <Card className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-mono">{a.username}@duck.com</span>
                <span className="text-sm text-muted">
                    {aliases} aliases{a.archived ? " · archived" : ""}
                </span>
            </div>
            {a.email && <span className="text-sm text-muted">Forwards to {a.email}</span>}
            <input
                aria-label={`Label for ${a.username}`}
                placeholder="Label"
                defaultValue={a.label}
                onBlur={(e) => e.target.value !== a.label && run(() => vault.save({ ...a, label: e.target.value.trim() }))}
                className="rounded-md bg-transparent px-1 text-sm outline-none focus:bg-white/5"
            />
            {error && <Notice>{error}</Notice>}
            <div className="flex flex-wrap gap-2">
                <Button tone="quiet" disabled={busy} onClick={() => run(() => vault.save({ ...a, archived: !a.archived }))}>
                    {a.archived ? "Unarchive" : "Archive"}
                </Button>
                <Button tone="quiet" onClick={onSignIn}>Sign in again</Button>
            </div>
        </Card>
    );
}
