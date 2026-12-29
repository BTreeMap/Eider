import { useState, type FormEvent } from "react";
import { Globe } from "lucide-react";
import { Button, Choice, CopyButton, Empty, InPlace, Made, SIZE, Tile, tooLong } from "noiseless";
import { eider } from "../emblem.tsx";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { address, type Address, type Username } from "../lib/vault.ts";
import { isOn, noteRecent, recallAccount, recent, rememberAccount } from "../local.ts";
import { ddg } from "../relay.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasList } from "./AliasList.tsx";
import { useAction } from "./useAction.ts";
import type { Go } from "./view.ts";

export function Create({ vault, snap, go }: { vault: Vault; snap: Snapshot; go: Go }) {
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    // Per browser: phone and laptop may differ.
    const { userId } = vault.keys;
    const [pinned] = useState(() => recallAccount("pin", userId, snap.accounts));
    const [picked, setPicked] = useState(() => pinned ?? recallAccount("account", userId, snap.accounts));
    const used = (name: Username) => void (pinned || rememberAccount("account", userId, snap.accounts, name));
    const [label, setLabel] = useState("");
    const [strict] = useState(() => isOn("sites"));
    const site = strict ? webAddress(label) : label.trim();
    const [made, setMade] = useState<{ address: Address; site: string } | null>(null);
    const [mine, setMine] = useState(() => recent(userId));
    const { busy, error, run, clear } = useAction();
    const account = accounts.find((a) => a.username === picked) ?? accounts[0];

    if (!account) {
        const allArchived = snap.accounts.size > 0;
        return (
            <section className="group">
                <Empty emblem={eider}>{allArchived ? "All Duck accounts are archived" : "No Duck accounts yet"}</Empty>
                <div className="line center">
                    <Button kind="main" onClick={() => go(allArchived ? { page: "accounts", archived: true } : { page: "accounts", adding: true })}>
                        {allArchived ? "Show accounts" : "Add account"}
                    </Button>
                </div>
            </section>
        );
    }
    // They are among newest, so each find stops early.
    const recentAliases = mine.flatMap((address) => {
        const a = snap.aliases.find((x) => x.address === address);
        return a && !a.archived && a.address !== made?.address ? [a] : [];
    });

    // On blur or Create, never while typing.
    const check = () => {
        if (site === null) throw new Error(NOT_WEB_ADDRESS);
        // DuckDuckGo cannot take an alias back
        const problem = tooLong(site, SIZE.line);
        if (problem) throw new Error(problem);
        return site;
    };
    const create = (e: FormEvent) => {
        e.preventDefault();
        void run(async () => {
            const site = check();
            const raw = await ddg.generate(account.token);
            const fresh = address(raw);
            if (!fresh) throw new Error(`Unexpected alias: ${raw}`);
            await vault.save({ alias: fresh, set: { account: account.username, created: Date.now(), label: site, active: true } });
            used(account.username);
            setMine(noteRecent(userId, fresh));
            setMade({ address: fresh, site });
            setLabel("");
        });
    };

    return (
        <>
            {made ? (
                <Made mark={<Tile id={made.site || made.address} large />} name={made.address} sub={made.site} again="Create another" onAgain={() => setMade(null)}>
                    <CopyButton text={made.address} autoFocus>
                        Copy
                    </CopyButton>
                </Made>
            ) : (
                <form className="group" onSubmit={create} onChange={clear}>
                    <div className="field first">
                        <Globe size={20} aria-hidden />
                        <InPlace error={error}>
                            <input
                                aria-label="Site"
                                placeholder="Site"
                                value={label}
                                onFocus={ddg.prepare}
                                onChange={(e) => setLabel(e.target.value)}
                                onBlur={() => {
                                    if (site) setLabel(site);
                                    else if (site === null) void run(async () => void check());
                                }}
                                aria-invalid={Boolean(error)}
                                autoCapitalize={strict ? "none" : undefined}
                                spellCheck={strict ? false : undefined}
                            />
                        </InPlace>
                        <Button type="submit" kind="main" busy={busy}>
                            Create
                        </Button>
                    </div>
                    {accounts.length > 1 && (
                        <div>
                            <Choice
                                label="Duck account"
                                shown={`${account.username}@duck.com`}
                                value={account.username}
                                onChange={(e) => {
                                    const name = e.target.value as Username;
                                    setPicked(name);
                                    used(name);
                                }}
                            >
                                {accounts.map((a) => (
                                    <option key={a.username} value={a.username}>
                                        {a.username}@duck.com
                                    </option>
                                ))}
                            </Choice>
                        </div>
                    )}
                </form>
            )}
            {recentAliases.length > 0 && (
                <section className="group">
                    <h2>Recent</h2>
                    <AliasList vault={vault} snap={snap} aliases={recentAliases} go={go} />
                </section>
            )}
        </>
    );
}
