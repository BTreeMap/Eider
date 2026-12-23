import { memo, type ReactNode } from "react";
import { Mail, Pencil } from "lucide-react";
import { Button } from "#kit/Button.tsx";
import { CopyIcon } from "#kit/Copy.tsx";
import { Menu, MenuItem } from "#kit/Menu.tsx";
import { Note } from "#kit/Note.tsx";
import { statusText, type Account, type Alias } from "../lib/vault.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AliasTile } from "./AliasTile.tsx";
import { nameOf } from "./names.ts";
import { useAlias } from "./useAlias.tsx";
import type { Go } from "./view.ts";

export const STEP = 100;

// Rows keep their place by address across searches, and one redraws only when its alias or account changed.
// Children come after the last alias, as rows of their own.
export function AliasList({ vault, snap, aliases, go, shown = STEP, onMore, children }: { vault: Vault; snap: Snapshot; aliases: readonly Alias[]; go: Go; shown?: number; onMore?: () => void; children?: ReactNode }) {
    return (
        <>
            <ul className="list">
                {aliases.slice(0, shown).map((a) => (
                    <AliasRow key={a.address} vault={vault} alias={a} account={snap.accounts.get(a.account)} go={go} />
                ))}
                {children}
            </ul>
            {aliases.length > shown && (
                <div className="line center">
                    <Button onClick={onMore}>Show more</Button>
                </div>
            )}
        </>
    );
}

const AliasRow = memo(function AliasRow({ vault, alias: a, account, go }: { vault: Vault; alias: Alias; account: Account | undefined; go: Go }) {
    const { error, question, items } = useAlias(vault, a, account);
    const { address } = a;
    return (
        <li>
            <div className={a.active ? "row" : "row off"}>
                <AliasTile alias={a} />
                <button type="button" className="what" onClick={() => go({ page: "alias", address })}>
                    <span className="cut">{nameOf(a)}</span>
                    {a.active ? a.label && <span className="soft small cut">{address}</span> : <span className="warn small">{statusText(a.active)}</span>}
                </button>
                <span className="ends">
                    <CopyIcon text={address} label={`Copy ${address}`} />
                    <Menu label={`More for ${address}`}>
                        <MenuItem icon={Mail} onSelect={() => go({ page: "alias", address, writing: true })}>
                            Write
                        </MenuItem>
                        <MenuItem icon={Pencil} onSelect={() => go({ page: "alias", address })}>
                            Edit
                        </MenuItem>
                        {items}
                    </Menu>
                </span>
            </div>
            {error && <Note>{error}</Note>}
            {question}
        </li>
    );
});
