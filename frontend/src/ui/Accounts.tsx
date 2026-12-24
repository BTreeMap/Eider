import { memo, useState, type FormEvent, type ReactNode } from "react";
import { AtSign, KeyRound, Pencil } from "lucide-react";
import { Button } from "#kit/Button.tsx";
import { CopyIcon } from "#kit/Copy.tsx";
import { InPlace } from "#kit/InPlace.tsx";
import { Menu, MenuItem } from "#kit/Menu.tsx";
import { Tile } from "#kit/Tile.tsx";
import { signIn, username, type Account, type Username } from "../lib/vault.ts";
import { ddg } from "../relay.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Folder } from "./Folder.tsx";
import { addressOf, countOf } from "./names.ts";
import { useAccount } from "./useAccount.tsx";
import { useAction } from "./useAction.ts";
import type { Go, View } from "./view.ts";

export function Accounts({ vault, snap, view, go }: { vault: Vault; snap: Snapshot; view: Extract<View, { page: "accounts" }>; go: Go }) {
    const all = [...snap.accounts.values()];
    const [active, archived] = [all.filter((a) => !a.archived), all.filter((a) => a.archived)];
    const list = (accounts: Account[], folder?: ReactNode) => (
        <ul className="list">
            {accounts.map((a) => (
                <AccountRow key={a.username} vault={vault} account={a} aliases={snap.counts.get(a.username) ?? 0} go={go} />
            ))}
            {folder}
        </ul>
    );

    if (view.archived) {
        return (
            <section className="group">
                <h2>Archived</h2>
                {list(archived)}
            </section>
        );
    }
    return (
        <>
            <SignIn vault={vault} snap={snap} autoFocus={view.adding ?? false} onDone={view.adding ? () => go({ page: "create" }) : undefined} />
            {all.length > 0 && (
                <section className="group">
                    <h2>Accounts</h2>
                    {list(active, archived.length > 0 && <Folder count={archived.length} onOpen={() => go({ page: "accounts", archived: true })} />)}
                </section>
            )}
        </>
    );
}

const AccountRow = memo(function AccountRow({ vault, account: a, aliases, go }: { vault: Vault; account: Account; aliases: number; go: Go }) {
    const { error, question, items } = useAccount(vault, a);
    const open = () => go({ page: "account", username: a.username });
    return (
        <li className="row">
            <Tile id={addressOf(a)} />
            <button type="button" className="what" onClick={open}>
                <span className="cut">{addressOf(a)}</span>
                <InPlace error={error}>
                    <span className="soft">{countOf(aliases)}</span>
                </InPlace>
            </button>
            <span className="ends">
                <CopyIcon text={addressOf(a)} label={`Copy ${addressOf(a)}`} />
                <Menu label={`More for ${addressOf(a)}`}>
                    <MenuItem icon={Pencil} onSelect={open}>
                        Edit
                    </MenuItem>
                    {items}
                </Menu>
            </span>
            {question}
        </li>
    );
});

type Step = { kind: "username" } | { kind: "passphrase"; username: Username } | { kind: "token"; username: Username };

// Adds new account, refreshes known one's token.
function SignIn({ vault, snap, autoFocus, onDone }: { vault: Vault; snap: Snapshot; autoFocus: boolean; onDone?: () => void }) {
    const [step, setStep] = useState<Step>({ kind: "username" });
    const [input, setInput] = useState("");
    const [secret, setSecret] = useState("");
    const { busy, error, run, clear } = useAction();
    const name = username(input);
    const store = (fresh: Pick<Account, "username" | "token" | "email">) => vault.save(signIn(fresh));
    const to = (next: Step) => {
        setStep(next);
        setSecret("");
        clear();
    };

    const submit = (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        void run(async () => {
            if (step.kind === "username") {
                if (!input) return;
                if (!name) throw new Error("Use only letters, numbers and underscores.");
                await ddg.loginLink(name);
                return to({ kind: "passphrase", username: name });
            }
            if (!secret.trim()) return;
            if (step.kind === "passphrase") {
                const a = await ddg.login(step.username, secret);
                await store({ username: username(a.username) ?? step.username, token: a.access_token, email: a.email });
            } else {
                await store({ username: step.username, token: secret.trim(), email: snap.accounts.get(step.username)?.email ?? "" });
            }
            to({ kind: "username" });
            setInput("");
            onDone?.();
        });
    };

    return (
        <form className="group" onSubmit={submit} onChange={clear}>
            <div className="field first">
                {step.kind === "username" ? (
                    <>
                        <AtSign size={20} aria-hidden />
                        <InPlace key="username" error={error}>
                            <span className="line">
                                <input
                                    aria-label="Duck address"
                                    placeholder="username"
                                    value={input}
                                    onChange={(e) => setInput(e.target.value.trim().replace(/@duck\.com$/i, ""))}
                                    aria-invalid={Boolean(error) || (input !== "" && !name)}
                                    autoFocus={autoFocus}
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect="off"
                                    spellCheck={false}
                                />
                                <span className="soft">@duck.com</span>
                            </span>
                        </InPlace>
                    </>
                ) : (
                    <>
                        <KeyRound size={20} aria-hidden />
                        <InPlace key={step.kind} error={error}>
                            <input
                                type={step.kind === "token" ? "password" : "text"}
                                aria-label={step.kind === "token" ? "Access token" : "One-time passphrase"}
                                placeholder={step.kind === "token" ? "Access token" : "One-time passphrase"}
                                value={secret}
                                onChange={(e) => setSecret(e.target.value)}
                                aria-invalid={Boolean(error)}
                                autoFocus
                                autoComplete={step.kind === "token" ? "off" : "one-time-code"}
                                autoCapitalize="none"
                                spellCheck={false}
                            />
                        </InPlace>
                    </>
                )}
                <Button type="submit" kind="main" busy={busy}>
                    Sign in
                </Button>
            </div>
            {step.kind === "passphrase" && <p className="soft">Check the inbox that {step.username}@duck.com forwards to.</p>}
            {name && (
                <div className="line">
                    {step.kind === "username" ? (
                        <Button kind="quiet" onClick={() => to({ kind: "token", username: name })}>
                            Use access token
                        </Button>
                    ) : (
                        <Button kind="quiet" onClick={() => to({ kind: "username" })}>
                            Cancel
                        </Button>
                    )}
                </div>
            )}
        </form>
    );
}
