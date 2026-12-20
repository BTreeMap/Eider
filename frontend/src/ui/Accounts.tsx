import { memo, useState } from "react";
import { ddg } from "../relay.ts";
import { MAX, signIn, username, type Account, type Username } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { count } from "./format.ts";
import { Button, Card, Disclosure, Field, Notice } from "./kit.tsx";
import { useConfirm } from "./useConfirm.tsx";
import { INLINE, MONO, ROW, ROW_ACTION, TITLE } from "./style.ts";
import { useAction } from "./useAction.ts";
import { useSynced } from "./useSynced.ts";

type Step = { kind: "closed" } | { kind: "username" } | { kind: "otp"; username: Username } | { kind: "token" };

// One action for new and known accounts: signing in adds a new account or refreshes a known one's token.
export function Accounts({ vault, snap, adding, onDone }: { vault: Vault; snap: Snapshot; adding: boolean; onDone?: () => void }) {
    const [step, setStep] = useState<Step>(adding ? { kind: "username" } : { kind: "closed" });
    const [input, setInput] = useState("");
    const [secret, setSecret] = useState("");
    const { busy, error, run } = useAction();

    const name = username(input);

    const store = (fresh: Pick<Account, "username" | "token" | "email">) => vault.save(signIn(fresh));

    const reset = () => {
        setStep({ kind: "closed" });
        setInput("");
        setSecret("");
    };
    const done = () => {
        reset();
        onDone?.();
    };

    const all = [...snap.accounts.values()];
    const [active, archived] = [all.filter((a) => !a.archived), all.filter((a) => a.archived)];
    const list = (accounts: Account[]) => (
        <ul className="grid grid-cols-1 gap-3">
            {accounts.map((a) => (
                <li key={a.username}>
                    <AccountRow vault={vault} account={a} aliases={snap.counts.get(a.username) ?? 0} />
                </li>
            ))}
        </ul>
    );

    return (
        <div className="grid grid-cols-1 gap-4">
            {active.length > 0 && list(active)}
            {step.kind === "closed" && <Button onClick={() => setStep({ kind: "username" })}>Sign in to a Duck account</Button>}
            {step.kind !== "closed" && (
                <Card className="grid grid-cols-1 gap-4">
                    <h2 className={TITLE}>Sign in to a Duck account</h2>
                    {(step.kind === "username" || step.kind === "token") && (
                        <Field
                            label="Duck address"
                            suffix="@duck.com"
                            placeholder="you"
                            value={input}
                            // A pasted full address keeps only the part before the suffix.
                            onChange={(e) => setInput(e.target.value.trim().replace(/@duck\.com$/i, ""))}
                            error={input && !name ? "Use letters, numbers and underscores only." : undefined}
                            autoFocus={step.kind === "username"}
                            autoComplete="off"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                        />
                    )}
                    {step.kind === "otp" && (
                        <Field
                            label="One-time passphrase"
                            hint={`Check the inbox ${step.username}@duck.com forwards to.`}
                            value={secret}
                            onChange={(e) => setSecret(e.target.value)}
                            autoFocus
                            autoComplete="one-time-code"
                        />
                    )}
                    {step.kind === "token" && (
                        <Field label="Access token" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" type="password" />
                    )}
                    {error && <Notice>{error}</Notice>}
                    {step.kind === "username" && (
                        <Button disabled={busy || !name} onClick={() => run(async () => {
                            await ddg.loginLink(name!);
                            setStep({ kind: "otp", username: name! });
                        })}>
                            Email me a passphrase
                        </Button>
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
                    <div className="flex flex-wrap justify-center gap-2">
                        {step.kind === "username" && <Button tone="quiet" onClick={() => setStep({ kind: "token" })}>Use an access token</Button>}
                        <Button tone="quiet" onClick={reset}>Cancel</Button>
                    </div>
                </Card>
            )}
            {archived.length > 0 && (
                <Disclosure label={`${archived.length} archived`} initiallyOpen={active.length === 0}>
                    <p className="text-center text-muted">New aliases can't come from these. Their aliases stay in your list.</p>
                    {list(archived)}
                </Disclosure>
            )}
        </div>
    );
}

// The address is the account's name; DuckDuckGo fixes it, so there is nothing to rename. Notes hold the
// user's own reminder and appear only here.
const AccountRow = memo(function AccountRow({ vault, account: a, aliases }: { vault: Vault; account: Account; aliases: number }) {
    const { busy, error, run } = useAction();
    const notes = useSynced<HTMLTextAreaElement>(a.label);
    const [dialog, confirm] = useConfirm();
    const meta = [count(aliases, "alias", "aliases"), a.email && `forwards to ${a.email}`].filter(Boolean).join(" · ");
    const archive = async () => {
        const ask = { title: `Archive ${a.username}@duck.com?`, body: "New aliases won't come from it. Its aliases stay in your list and keep forwarding mail.", action: "Archive", skip: "archive" } as const;
        if (a.archived || (await confirm(ask))) run(() => vault.save({ account: a.username, set: { archived: !a.archived } }));
    };
    return (
        <Card className="grid grid-cols-1">
            <div className={ROW}>
                <span className={`min-w-0 flex-1 truncate ${MONO}`}>{a.username}@duck.com</span>
                <Button tone="quiet" disabled={busy} className={ROW_ACTION} onClick={() => void archive()}>
                    {a.archived ? "Unarchive" : "Archive"}
                </Button>
            </div>
            <textarea
                ref={notes}
                aria-label={`Notes on ${a.username}@duck.com`}
                placeholder="Notes"
                rows={1}
                maxLength={MAX.label}
                defaultValue={a.label}
                onBlur={(e) => e.target.value !== a.label && run(() => vault.save({ account: a.username, set: { label: e.target.value } }))}
                className={`resize-none field-sizing-content ${INLINE}`}
            />
            <p className={`${ROW} text-muted`}>
                <span className="truncate" title={meta}>
                    {meta}
                </span>
            </p>
            {error && <Notice className="mt-2">{error}</Notice>}
            {dialog}
        </Card>
    );
});
