import { Archive, ArchiveRestore } from "lucide-react";
import { MenuItem } from "#kit/Menu.tsx";
import { Tile } from "#kit/Tile.tsx";
import { useConfirm } from "#kit/useConfirm.tsx";
import type { Account } from "../lib/vault.ts";
import { isOn, setOn } from "../local.ts";
import type { Vault } from "../vault.ts";
import { addressOf } from "./names.ts";
import { useAction } from "./useAction.ts";

// What can be done with a Duck account, in its row and on its page.
export function useAccount(vault: Vault, a: Account) {
    const { error, run } = useAction();
    const [question, confirm] = useConfirm();
    const save = (set: Partial<Pick<Account, "label" | "archived">>) => run(() => vault.save({ account: a.username, set }));
    const archive = async () => {
        const ask = { tile: <Tile id={addressOf(a)} large />, title: `Archive ${addressOf(a)}?`, body: "Its aliases stay in your list, and email still arrives.", action: "Archive", onStop: () => setOn("archive", false) };
        if (a.archived || !isOn("archive") || (await confirm(ask))) void save({ archived: !a.archived });
    };
    const items = (
        <MenuItem icon={a.archived ? ArchiveRestore : Archive} onSelect={archive}>
            {a.archived ? "Unarchive" : "Archive"}
        </MenuItem>
    );
    return { error, question, save, items };
}
