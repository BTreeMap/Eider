import { CopyButton } from "#kit/Copy.tsx";
import { InPlace } from "#kit/InPlace.tsx";
import { Menu } from "#kit/Menu.tsx";
import { Tile } from "#kit/Tile.tsx";
import type { Account } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { addressOf, countOf } from "./names.ts";
import { useAccount } from "./useAccount.tsx";
import { useAction } from "./useAction.ts";
import { useSynced } from "./useSynced.ts";
import type { View } from "./view.ts";

export function AccountPage({ vault, snap, view }: { vault: Vault; snap: Snapshot; view: Extract<View, { page: "account" }> }) {
    const account = snap.accounts.get(view.username);
    return account && <Loaded vault={vault} account={account} aliases={snap.counts.get(account.username) ?? 0} />;
}

// DuckDuckGo fixes address: no rename.
function Loaded({ vault, account: a, aliases }: { vault: Vault; account: Account; aliases: number }) {
    const { error, question, items } = useAccount(vault, a);
    const saving = useAction();
    const notes = useSynced<HTMLTextAreaElement>(a.label);
    return (
        <>
            <section className="group">
                <div className="head">
                    <div>
                        <Tile id={addressOf(a)} large />
                        <div className="grow">
                            <h1 className="cut">{addressOf(a)}</h1>
                            <InPlace error={error}>
                                <span className="soft">{countOf(aliases)}</span>
                            </InPlace>
                        </div>
                    </div>
                    <div className="line">
                        <CopyButton text={addressOf(a)}>Copy</CopyButton>
                        <Menu ring>{items}</Menu>
                    </div>
                </div>
                {question}
            </section>
            <section className="paper facts">
                {a.email && (
                    <div>
                        <span>Inbox</span>
                        <span className="cut" title={a.email}>
                            {a.email}
                        </span>
                    </div>
                )}
                <label>
                    <span>Notes</span>
                    <InPlace error={saving.error}>
                        <textarea
                            ref={notes}
                            aria-label="Notes"
                            rows={2}
                            defaultValue={a.label}
                            aria-invalid={Boolean(saving.error)}
                            onChange={saving.clear}
                            onBlur={({ target: { value } }) => value !== a.label && saving.run(() => vault.save({ account: a.username, set: { label: value } }))}
                        />
                    </InPlace>
                </label>
            </section>
        </>
    );
}
