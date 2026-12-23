import { Archive, ArchiveRestore, Power, PowerOff } from "lucide-react";
import { MenuItem } from "#kit/Menu.tsx";
import { useConfirm } from "#kit/useConfirm.tsx";
import type { Account, Alias } from "../lib/vault.ts";
import { isOn, setOn } from "../local.ts";
import { ddg } from "../relay.ts";
import type { Vault } from "../vault.ts";
import { AliasTile } from "./AliasTile.tsx";
import { nameOf } from "./names.ts";
import { useAction } from "./useAction.ts";

// What can be done with an alias, in its row and on its page.
export function useAlias(vault: Vault, a: Alias, account: Account | undefined) {
    const { busy, error, run } = useAction();
    const [question, confirm] = useConfirm();
    const tile = <AliasTile alias={a} large />;
    const save = (set: Partial<Pick<Alias, "label" | "notes" | "archived" | "active">>) => run(() => vault.save({ alias: a.address, set }));

    const archive = async () => {
        const ask = { tile, title: `Archive ${nameOf(a)}?`, body: "Email still arrives.", action: "Archive", onStop: () => setOn("archive", false) };
        if (a.archived || !isOn("archive") || (await confirm(ask))) void save({ archived: !a.archived });
    };
    // Deactivating stops email, so it always asks. Reactivating only brings it back.
    const power = async () => {
        const ask = { tile, title: `Deactivate ${nameOf(a)}?`, body: "Email to this alias stops arriving.", action: "Deactivate" };
        if (a.active && !(await confirm(ask))) return;
        void run(async () => {
            if (!account) throw new Error(`Sign in to ${a.account}@duck.com first.`);
            await vault.save({ alias: a.address, set: { active: await ddg.setActive(account.token, a.address, !a.active) } });
        });
    };

    const items = (
        <>
            {a.active !== null && (
                <MenuItem icon={a.active ? Power : PowerOff} onSelect={power}>
                    {a.active ? "Deactivate" : "Reactivate"}
                </MenuItem>
            )}
            <MenuItem icon={a.archived ? ArchiveRestore : Archive} onSelect={archive}>
                {a.archived ? "Unarchive" : "Archive"}
            </MenuItem>
        </>
    );
    return { busy, error, question, save, items };
}
