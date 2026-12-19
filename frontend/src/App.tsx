import { useState, useSyncExternalStore } from "react";
import { AtSign, Plus, Settings as Cog, UserRound } from "lucide-react";
import { explain } from "./api.ts";
import * as session from "./session.ts";
import { Vault, type Keys } from "./vault.ts";
import { Accounts } from "./ui/Accounts.tsx";
import { Aliases } from "./ui/Aliases.tsx";
import { Generate } from "./ui/Generate.tsx";
import { count } from "./ui/format.ts";
import { Notice } from "./ui/kit.tsx";
import { TITLE } from "./ui/style.ts";
import { Settings } from "./ui/Settings.tsx";
import { SignIn } from "./ui/SignIn.tsx";

// Icons only: a tab whose icon needs a caption has the wrong icon. Labels are for screen readers.
const TABS = [
    { id: "generate", label: "New alias", icon: Plus },
    { id: "aliases", label: "Aliases", icon: AtSign },
    { id: "accounts", label: "Duck accounts", icon: UserRound },
    { id: "settings", label: "Settings", icon: Cog },
] as const;

type Tab = (typeof TABS)[number]["id"];

export function App() {
    const [vault, setVault] = useState<Vault | null>(null);
    const [error, setError] = useState<string | null>(null);

    const unlock = async (keys: Keys) => {
        try {
            setVault(await Vault.open(keys));
        } catch (e) {
            setError(explain(e));
        }
    };

    return (
        <div className="mx-auto grid min-h-dvh grid-cols-1 max-w-2xl content-start gap-4 px-4 pt-6 pb-24">
            <header className="flex items-center gap-2">
                <img src="/favicon.svg" alt="" width={28} height={28} />
                <h1 className={TITLE}>Eider</h1>
            </header>
            {error && <Notice>{error}</Notice>}
            {vault ? (
                <Unlocked
                    vault={vault}
                    onLock={() => {
                        vault.lock();
                        setVault(null);
                        void session.signOut();
                    }}
                />
            ) : (
                <SignIn onUnlock={unlock} />
            )}
        </div>
    );
}

function Unlocked({ vault, onLock }: { vault: Vault; onLock: () => void }) {
    const snap = useSyncExternalStore(vault.subscribe, vault.getSnapshot);
    const [tab, setTab] = useState<Tab>("generate");
    const [adding, setAdding] = useState(false);
    const go = (t: Tab) => {
        setAdding(false);
        setTab(t);
    };

    return (
        <>
            {snap.error && <Notice>{snap.error}</Notice>}
            {snap.pending > 0 && <Notice tone="pending">{count(snap.pending, "change", "changes")} waiting to sync.</Notice>}
            <main>
                {tab === "generate" && <Generate vault={vault} snap={snap} onAddAccount={() => { go("accounts"); setAdding(true); }} />}
                {tab === "aliases" && <Aliases vault={vault} snap={snap} />}
                {tab === "accounts" && <Accounts key={String(adding)} vault={vault} snap={snap} adding={adding} onDone={adding ? () => go("generate") : undefined} />}
                {tab === "settings" && <Settings vault={vault} onLock={onLock} />}
            </main>
            <nav className="fixed inset-x-0 bottom-0 border-t border-line bg-canvas/70 pb-[env(safe-area-inset-bottom)] backdrop-blur-[25px]">
                <ul className="mx-auto grid max-w-2xl grid-cols-4">
                    {TABS.map(({ id, label, icon: Icon }) => (
                        <li key={id}>
                            <button
                                onClick={() => go(id)}
                                aria-label={label}
                                aria-current={tab === id ? "page" : undefined}
                                className={`flex min-h-14 w-full items-center justify-center ${tab === id ? "text-ink" : "text-muted hover:text-ink"}`}
                            >
                                <Icon size={24} strokeWidth={tab === id ? 2.25 : 1.75} aria-hidden />
                            </button>
                        </li>
                    ))}
                </ul>
            </nav>
        </>
    );
}
