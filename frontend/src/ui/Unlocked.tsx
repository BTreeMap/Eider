import { useSyncExternalStore } from "react";
import { AtSign, ChevronLeft, LoaderCircle, Lock, Plus, RefreshCw, Settings2, UserRound } from "lucide-react";
import { Button, IconButton } from "#kit/Button.tsx";
import { Unread } from "#kit/Unread.tsx";
import { readAhead } from "#kit/useAnswer.ts";
import { eider } from "../face.tsx";
import { PASSKEYS } from "../passkeys.ts";
import type { Snapshot, Vault } from "../vault.ts";
import { AccountPage } from "./AccountPage.tsx";
import { Accounts } from "./Accounts.tsx";
import { Aliases } from "./Aliases.tsx";
import { AliasPage } from "./AliasPage.tsx";
import { Create } from "./Create.tsx";
import { Settings } from "./Settings.tsx";
import { useTrail } from "./useTrail.ts";
import { TAB, type Go, type View } from "./view.ts";

const TABS = [
    { page: "create", name: "Create", icon: Plus, reads: [] },
    { page: "aliases", name: "Aliases", icon: AtSign, reads: [] },
    { page: "accounts", name: "Accounts", icon: UserRound, reads: [] },
    { page: "settings", name: "Settings", icon: Settings2, reads: [PASSKEYS] },
] as const;

export function Unlocked({ vault, onLock }: { vault: Vault; onLock: () => void }) {
    const snap = useSyncExternalStore(vault.subscribe, vault.getSnapshot);
    const { view, at, go, amend } = useTrail<View>({ page: "create" });
    const inside = view.page === "alias" || view.page === "account" || ("archived" in view && view.archived);

    return (
        <div className="page">
            <header>
                {inside && (
                    <button type="button" className="button icon back" title="Back" aria-label="Back" onClick={() => history.back()}>
                        <ChevronLeft size={24} aria-hidden />
                    </button>
                )}
                <span className="app">
                    <img src="/favicon.svg" alt="" width={36} height={36} />
                    Eider
                </span>
                <SyncStatus vault={vault} snap={snap} />
                <nav className="tabs">
                    {TABS.map(({ page, name, icon: Icon, reads }) => (
                        <button key={page} {...readAhead(() => reads)} type="button" className="button quiet" title={name} aria-current={TAB[view.page] === page ? "page" : undefined} onClick={() => go({ page })}>
                            <Icon size={20} aria-hidden />
                            <span>{name}</span>
                        </button>
                    ))}
                </nav>
                <span className="ends">
                    <IconButton label="Lock" icon={Lock} onClick={onLock} />
                </span>
            </header>
            <main key={at}>
                {snap.known ? (
                    <Screen vault={vault} snap={snap} view={view} go={go} amend={amend} />
                ) : (
                    <Unread face={eider} busy={!snap.error} onRetry={() => vault.retry()}>
                        Your vault could not be loaded
                    </Unread>
                )}
            </main>
        </div>
    );
}

function Screen({ vault, snap, view, go, amend }: { vault: Vault; snap: Snapshot; view: View; go: Go; amend: Go }) {
    return (
        <>
            {view.page === "create" && <Create vault={vault} snap={snap} go={go} />}
            {view.page === "aliases" && <Aliases vault={vault} snap={snap} view={view} go={go} amend={amend} />}
            {view.page === "alias" && <AliasPage vault={vault} snap={snap} view={view} />}
            {view.page === "accounts" && <Accounts vault={vault} snap={snap} view={view} go={go} />}
            {view.page === "account" && <AccountPage vault={vault} snap={snap} view={view} />}
            {view.page === "settings" && <Settings vault={vault} snap={snap} />}
        </>
    );
}

function SyncStatus({ vault, snap }: { vault: Vault; snap: Snapshot }) {
    if (!snap.known) return null;
    if (snap.error) {
        return (
            <Button kind="quiet" icon={RefreshCw} title={snap.error} onClick={() => vault.retry()}>
                {snap.pending ? "Not saved" : "Not synced"}
            </Button>
        );
    }
    if (!snap.pending) return null;
    return <LoaderCircle size={20} className="soft slow" role="img" aria-label="Saving" />;
}
