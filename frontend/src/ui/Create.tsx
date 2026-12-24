import { useState, type FormEvent } from "react";
import { Globe } from "lucide-react";
import { Empty } from "#kit/Animal.tsx";
import { Button } from "#kit/Button.tsx";
import { Choice } from "#kit/Choice.tsx";
import { CopyButton } from "#kit/Copy.tsx";
import { InPlace } from "#kit/InPlace.tsx";
import { Made } from "#kit/Made.tsx";
import { SIZE, tooLong } from "#kit/sizes.ts";
import { Tile } from "#kit/Tile.tsx";
import { eider } from "../face.tsx";
import { NOT_WEB_ADDRESS, webAddress } from "../lib/site.ts";
import { address, type Address } from "../lib/vault.ts";
import { isOn, noteRecent, recall, recent, remember } from "../local.ts";
import { ddg } from "../relay.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasList } from "./AliasList.tsx";
import { useAction } from "./useAction.ts";
import type { Go } from "./view.ts";

export function Create({ vault, snap, go }: { vault: Vault; snap: Snapshot; go: Go }) {
    const accounts = [...snap.accounts.values()].filter((a) => !a.archived);
    // Per browser: phone and laptop may differ.
    const memory = `account.${vault.keys.userId}`;
    const [pinned] = useState(() => recall(`pin.${vault.keys.userId}`));
    const [picked, setPicked] = useState(() => pinned ?? recall(memory));
    const [label, setLabel] = useState("");
    const [strict] = useState(() => isOn("sites"));
    const site = strict ? webAddress(label) : label.trim();
    const [made, setMade] = useState<{ address: Address; site: string } | null>(null);
    const [mine, setMine] = useState(() => recent(vault.keys.userId));
    const { busy, error, run, clear } = useAction();
    const account = accounts.find((a) => a.username === picked) ?? accounts[0];

    if (!account) {
        const allArchived = snap.accounts.size > 0;
        return (
            <section className="group">
                <Empty face={eider}>{allArchived ? "All Duck accounts are archived" : "No Duck accounts yet"}</Empty>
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
        const problem = tooLong("The site", site, SIZE.line);
        if (problem) throw new Error(problem);
        return site;
    };
    const create = (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        void run(async () => {
            const site = check();
            const raw = await ddg.generate(account.token);
            const fresh = address(raw);
            if (!fresh) throw new Error(`DuckDuckGo sent an unexpected address: ${raw}`);
            await vault.save({ alias: fresh, set: { account: account.username, created: Date.now(), label: site, active: true } });
            if (!pinned) remember(memory, account.username);
            setMine(noteRecent(vault.keys.userId, fresh));
            setMade({ address: fresh, site });
            setLabel("");
        });
    };

    return (
        <>
            {made ? (
                <Made tile={<Tile id={made.site || made.address} large />} name={made.address} sub={made.site} again="Create another" onAgain={() => setMade(null)}>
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
                                    setPicked(e.target.value);
                                    if (!pinned) remember(memory, e.target.value);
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
