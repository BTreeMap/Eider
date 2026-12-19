import { useState } from "react";
import { ddg } from "../relay.ts";
import { signIn, username, type Account, type Username } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { count } from "./format.ts";
import { Button, Card, Field, Notice } from "./kit.tsx";
import { INLINE } from "./style.ts";
import { useAction } from "./useAction.ts";

type Step = { kind: "closed" } | { kind: "username" } | { kind: "otp"; username: Username } | { kind: "token" };

// One action for new and known accounts: signing in adds a new account or refreshes a known one's token.
export function Accounts({ vault, snap, adding, onDone }: { vault: Vault; snap: Snapshot; adding: boolean; onDone?: () => void }) {
    const [step, setStep] = useState<Step>(adding ? { kind: "username" } : { kind: "closed" });
    const [input, setInput] = useState("");
    const [secret, setSecret] = useState("");
    const { busy, error, run } = useAction();

    const name = username(input);

    // A known username keeps its label and archive flag and gets the new credentials.
    const store = (fresh: Pick<Account, "username" | "token" | "email">) => vault.save(signIn(snap.accounts.has(fresh.username), fresh));

    const reset = () => {
        setStep({ kind: "closed" });
        setInput("");
        setSecret("");
    };
    const done = () => {
        reset();
        onDone?.();
    };

    return (
        <div className="grid grid-cols-1 gap-4">
            {[...snap.accounts.values()].map((a) => (
                <AccountRow
                    key={a.username}
                    vault={vault}
                    account={a}
                    aliases={snap.aliases.filter((x) => x.account === a.username).length}
                />
            ))}
            {step.kind === "closed" && <Button onClick={() => setStep({ kind: "username" })}>Sign in to a Duck account</Button>}
            {step.kind !== "closed" && (
                <Card className="grid grid-cols-1 gap-4">
                    <h2 className="text-lg font-medium tracking-tight">Sign in to a Duck account</h2>
                    {(step.kind === "username" || step.kind === "token") && (
                        <Field label="Duck address" placeholder="you@duck.com" value={input} onChange={(e) => setInput(e.target.value)} autoComplete="off" />
                    )}
                    {step.kind === "otp" && (
                        <Field
                            label="One-time passphrase"
                            hint={`DuckDuckGo sent it to the inbox ${step.username}@duck.com forwards to.`}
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
                                done();
                            })}>
                                Sign in
                            </Button>
                        )}
                        {step.kind === "token" && (
                            <Button disabled={busy || !name || !secret.trim()} onClick={() => run(async () => {
                                await store({ username: name!, token: secret.trim(), email: snap.accounts.get(name!)?.email ?? "" });
                                done();
                            })}>
                                Sign in
                            </Button>
                        )}
                        <Button tone="quiet" onClick={reset}>Cancel</Button>
                    </div>
                </Card>
            )}
        </div>
    );
}

function AccountRow({ vault, account: a, aliases }: { vault: Vault; account: Account; aliases: number }) {
    const { busy, error, run } = useAction();
    return (
        <Card className={`grid grid-cols-1 gap-1 p-4 ${a.archived ? "opacity-60" : ""}`}>
            <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate px-1 font-mono text-sm">{a.username}@duck.com</span>
                <span className="shrink-0 whitespace-nowrap text-sm text-muted">{count(aliases, "alias", "aliases")}</span>
            </div>
            <div className="flex items-center gap-2">
                <input
                    aria-label={`Name of ${a.username}@duck.com`}
                    placeholder="Name"
                    defaultValue={a.label}
                    onBlur={(e) => e.target.value !== a.label && run(() => vault.save({ account: a.username, set: { label: e.target.value.trim() } }))}
                    className={`flex-1 ${INLINE}`}
                />
                <Button tone="quiet" disabled={busy} className="min-h-9 shrink-0 px-3" onClick={() => run(() => vault.save({ account: a.username, set: { archived: !a.archived } }))}>
                    {a.archived ? "Unarchive" : "Archive"}
                </Button>
            </div>
            {a.email && <span className="truncate px-1 text-sm text-muted">Forwards to {a.email}</span>}
            {error && <Notice>{error}</Notice>}
        </Card>
    );
}
