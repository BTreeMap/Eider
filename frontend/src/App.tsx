import { useState, useSyncExternalStore } from "react";
import { AtSign, List, PenLine, Settings as Cog, Users } from "lucide-react";
import { explain } from "./api.ts";
import * as session from "./session.ts";
import { Vault, type Keys } from "./vault.ts";
import { Accounts } from "./ui/Accounts.tsx";
import { Aliases } from "./ui/Aliases.tsx";
import { Compose } from "./ui/Compose.tsx";
import { Generate } from "./ui/Generate.tsx";
import { Notice } from "./ui/kit.tsx";
import { Settings } from "./ui/Settings.tsx";
import { SignIn } from "./ui/SignIn.tsx";

const TABS = [
    { id: "generate", label: "Generate", icon: AtSign },
    { id: "aliases", label: "Aliases", icon: List },
    { id: "accounts", label: "Accounts", icon: Users },
    { id: "compose", label: "Compose", icon: PenLine },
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
        <div className="mx-auto grid min-h-dvh max-w-2xl content-start gap-4 px-4 pt-6 pb-24">
            <header className="flex items-center gap-2">
                <img src="/favicon.svg" alt="" width={28} height={28} />
                <h1 className="text-xl font-semibold">Eider</h1>
            </header>
            {error && <Notice>{error}</Notice>}
            {vault ? (
                <Unlocked
                    vault={vault}
                    onLock={() => {
                        vault.lock();
                        setVault(null);
                    }}
                    onSignOut={async () => {
                        vault.lock();
                        setVault(null);
                        await session.signOut();
                    }}
                />
            ) : (
                <SignIn onUnlock={unlock} />
            )}
        </div>
    );
}

function Unlocked({ vault, onLock, onSignOut }: { vault: Vault; onLock: () => void; onSignOut: () => void }) {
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
            {snap.pending > 0 && <Notice tone="info">{snap.pending} change(s) waiting to sync.</Notice>}
            <main>
                {tab === "generate" && <Generate vault={vault} snap={snap} onAddAccount={() => { go("accounts"); setAdding(true); }} />}
                {tab === "aliases" && <Aliases vault={vault} snap={snap} />}
                {tab === "accounts" && <Accounts key={String(adding)} vault={vault} snap={snap} adding={adding} />}
                {tab === "compose" && <Compose snap={snap} />}
                {tab === "settings" && <Settings vault={vault} onLock={onLock} onSignOut={onSignOut} />}
            </main>
            <nav className="fixed inset-x-0 bottom-0 border-t border-stone-200 bg-white/95 backdrop-blur dark:border-stone-800 dark:bg-stone-950/95">
                <ul className="mx-auto grid max-w-2xl grid-cols-5">
                    {TABS.map(({ id, label, icon: Icon }) => (
                        <li key={id}>
                            <button
                                onClick={() => go(id)}
                                aria-current={tab === id ? "page" : undefined}
                                className={`flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-xs ${tab === id ? "text-sea-600 dark:text-sea-100" : "text-stone-500"}`}
                            >
                                <Icon size={20} aria-hidden />
                                {label}
                            </button>
                        </li>
                    ))}
                </ul>
            </nav>
        </>
    );
}
