import { useId, useState } from "react";
import { ChevronDown, LoaderCircle, Plus } from "lucide-react";
import { isOn, noteRecent, recall, recent, remember } from "../local.ts";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { ddg } from "../relay.ts";
import { address, MAX } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { Address, Button, Card, CopyButton, Field, Notice } from "./kit.tsx";
import { INPUT, MONO, ROW, ROW_ICON, TITLE } from "./style.ts";
import { useAction } from "./useAction.ts";

export function Generate({ vault, snap, onAddAccount, onShowAccounts }: { vault: Vault; snap: Snapshot; onAddAccount: () => void; onShowAccounts: () => void }) {
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    // Each device keeps its own default: the account set in Settings, else the one it used last, else the first.
    // A phone and a laptop can default to different accounts.
    const memory = `account.${vault.keys.userId}`;
    const [pinned] = useState(() => recall(`pin.${vault.keys.userId}`));
    const [picked, setPicked] = useState(() => pinned ?? recall(memory));
    const [label, setLabel] = useState("");
    // Checked when the field loses focus or on New alias, never while typing.
    const [strict] = useState(() => isOn("sites"));
    const [checked, setChecked] = useState(false);
    const site = strict ? webAddress(label) : label.trim();
    const [made, setMade] = useState<string | null>(null);
    const [mine, setMine] = useState(() => recent(vault.keys.userId));
    const { busy, error, run } = useAction();
    const pick = useId();
    const account = accounts.find((a) => a.username === picked) ?? accounts[0];

    if (!account) {
        const archivedOnly = snap.accounts.size > 0;
        return (
            <Card className="grid grid-cols-1 gap-4">
                <h2 className={TITLE}>{archivedOnly ? "Your Duck accounts are archived" : "No Duck account yet"}</h2>
                {archivedOnly ? <Button onClick={onShowAccounts}>Show Duck accounts</Button> : <Button onClick={onAddAccount}>Sign in to a Duck account</Button>}
            </Card>
        );
    }
    // Made on this device, shown as the vault has them now. They are among the newest, so each find stops early.
    const recentAliases = mine.flatMap((address) => {
        const a = snap.aliases.find((x) => x.address === address);
        return a && !a.archived ? [a] : [];
    });

    const generate = () =>
        run(async () => {
            if (site === null) return setChecked(true);
            const raw = await ddg.generate(account.token);
            const fresh = address(raw);
            if (!fresh) throw new Error(`DuckDuckGo sent an unexpected address: ${raw}`);
            await vault.save({ alias: fresh, set: { account: account.username, created: Date.now(), label: site, active: true } });
            if (!pinned) remember(memory, account.username);
            setMine(noteRecent(vault.keys.userId, fresh));
            setMade(fresh);
            setLabel("");
            setChecked(false);
        });

    return (
        <div className="grid grid-cols-1 gap-4">
            <Card className="grid grid-cols-1 gap-4">
                {accounts.length > 1 && (
                    <div className="grid grid-cols-1 gap-2">
                        <label htmlFor={pick} className="justify-self-start font-medium">
                            Duck account
                        </label>
                        <div className="relative grid grid-cols-1">
                            <select id={pick} className={`appearance-none pr-10 ${INPUT}`} value={account.username} onChange={(e) => {
                                    setPicked(e.target.value);
                                    if (!pinned) remember(memory, e.target.value);
                                }}>
                                {accounts.map((a) => (
                                    <option key={a.username} value={a.username}>
                                        {a.username}@duck.com
                                    </option>
                                ))}
                            </select>
                            <ChevronDown size={16} className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-muted" aria-hidden />
                        </div>
                    </div>
                )}
                <Field
                    label="Site"
                    placeholder="github.com"
                    maxLength={MAX.label}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    onBlur={() => {
                        setChecked(true);
                        if (site) setLabel(site);
                    }}
                    error={checked && site === null ? NOT_WEB_ADDRESS : undefined}
                    autoCapitalize={strict ? "none" : undefined}
                    spellCheck={strict ? false : undefined}
                />
                {error && <Notice>{error}</Notice>}
                <Button onClick={generate} disabled={busy}>
                    {busy ? <LoaderCircle size={18} className="motion-safe:animate-spin" aria-hidden /> : <Plus size={18} aria-hidden />}
                    New alias
                </Button>
                {made && <Address value={made} fresh />}
            </Card>
            {recentAliases.length > 0 && (
                <Card className="grid grid-cols-1 gap-4">
                    <h2 className={TITLE}>Recent</h2>
                    <ul className="-my-1 divide-y divide-line">
                        {recentAliases.map((a) => (
                            <li key={a.address} className="grid grid-cols-1 py-1">
                                <div className={ROW}>
                                    <span className={`min-w-0 flex-1 truncate ${MONO}`} title={a.address}>
                                        {a.address}
                                    </span>
                                    <CopyButton text={a.address} className={ROW_ICON} />
                                </div>
                                {a.label && (
                                    <p className={`${ROW} text-muted`}>
                                        <span className="truncate">{a.label}</span>
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                </Card>
            )}
        </div>
    );
}
