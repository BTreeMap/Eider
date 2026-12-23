import { CopyButton } from "#kit/Copy.tsx";
import { Menu } from "#kit/Menu.tsx";
import { Note } from "#kit/Note.tsx";
import { Tile } from "#kit/Tile.tsx";
import { MAX, type Account } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { addressOf, countOf } from "./names.ts";
import { useAccount } from "./useAccount.tsx";
import { useSynced } from "./useSynced.ts";
import type { View } from "./view.ts";

export function AccountPage({ vault, snap, view }: { vault: Vault; snap: Snapshot; view: Extract<View, { page: "account" }> }) {
    const account = snap.accounts.get(view.username);
    return account && <Loaded vault={vault} account={account} aliases={snap.counts.get(account.username) ?? 0} />;
}

// DuckDuckGo fixes the address, so there is nothing to rename. Notes hold the user's own reminder.
function Loaded({ vault, account: a, aliases }: { vault: Vault; account: Account; aliases: number }) {
    const { error, question, save, items } = useAccount(vault, a);
    const notes = useSynced<HTMLTextAreaElement>(a.label);
    return (
        <>
            <section className="group">
                <div className="head">
                    <div>
                        <Tile id={addressOf(a)} large />
                        <div className="grow">
                            <h1 className="cut">{addressOf(a)}</h1>
                            <p className="soft">{countOf(aliases)}</p>
                        </div>
                    </div>
                    <div className="line">
                        <CopyButton text={addressOf(a)}>Copy</CopyButton>
                        <Menu ring>{items}</Menu>
                    </div>
                </div>
                {error && <Note>{error}</Note>}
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
                    <textarea ref={notes} aria-label="Notes" rows={2} maxLength={MAX.label} defaultValue={a.label} onBlur={(e) => e.target.value !== a.label && save({ label: e.target.value })} />
                </label>
            </section>
        </>
    );
}
