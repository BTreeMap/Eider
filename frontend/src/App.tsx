import { useEffect, useState, useSyncExternalStore } from "react";
import { AtSign, LoaderCircle, Plus, RefreshCw, Settings as Cog, UserRound } from "lucide-react";
import { ApiError, explain } from "./api.ts";
import { kept } from "./idb.ts";
import { isOn, recall, remember, watch } from "./local.ts";
import * as session from "./session.ts";
import { Vault, type Keys } from "./vault.ts";
import { Accounts } from "./ui/Accounts.tsx";
import { Aliases } from "./ui/Aliases.tsx";
import { Generate } from "./ui/Generate.tsx";
import { Notice } from "./ui/kit.tsx";
import { FOCUS, TITLE } from "./ui/style.ts";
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

// With "Stay unlocked" on, a page load reopens the vault from the keys this browser kept. An ended
// session (expired, or the user deleted) drops them, and the passkey prompt takes over.
async function restore(): Promise<Vault | null> {
    const keys = isOn("stay") ? await kept.get() : undefined;
    if (!keys) return null;
    try {
        return await Vault.open(keys, true);
    } catch (e) {
        if (e instanceof ApiError && e.code === "unauthorized") await kept.clear();
        return null;
    }
}

// Starts once per page load, before the first render.
const restoring = restore();

export function App() {
    const [vault, setVault] = useState<Vault | null>(null);
    const [restored, setRestored] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // A device that has unlocked before opens the passkey prompt on load, but not right after Lock.
    const [auto, setAuto] = useState(() => isOn("prompt") && recall("returning") === "1");

    useEffect(() => {
        void restoring.then((v) => {
            if (v) setVault(v);
            setRestored(true);
        });
    }, []);

    // Stay unlocked turned off in another tab: this tab stops keeping a copy too.
    useEffect(() => vault ? watch("stay", (on) => void (on || vault.forget())) : undefined, [vault]);

    const unlock = async (keys: Keys) => {
        try {
            setVault(await Vault.open(keys, isOn("stay")));
            remember("returning", "1");
            if (isOn("stay")) await kept.put(keys);
        } catch (e) {
            setError(explain(e));
        }
    };

    return (
        <div className="mx-auto grid min-h-dvh grid-cols-1 max-w-2xl content-start gap-4 px-4 pt-6 pb-24">
            <header className="flex min-h-9 items-center gap-2">
                <img src="/favicon.svg" alt="" width={28} height={28} />
                <h1 className={TITLE}>Eider</h1>
                {vault && <SyncStatus vault={vault} />}
            </header>
            {error && <Notice>{error}</Notice>}
            {vault ? (
                <Unlocked
                    vault={vault}
                    onLock={() => {
                        vault.lock();
                        setVault(null);
                        setAuto(false);
                        void kept.clear();
                        void session.signOut();
                    }}
                />
            ) : (
                restored && <SignIn onUnlock={unlock} auto={auto} />
            )}
        </div>
    );
}

// Saves show on screen at once and sync in the background. A save still waiting after 1.5 s shows
// "Saving" (the delay is a CSS animation, so quick saves never flash); a failed one offers a retry.
function SyncStatus({ vault }: { vault: Vault }) {
    const { pending, error } = useSyncExternalStore(vault.subscribe, vault.getSnapshot);
    if (!pending) return null;
    if (error)
        return (
            <button onClick={() => void vault.flush()} className={`ml-auto inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 -mr-3 text-pending transition-colors hover:bg-white/5 ${FOCUS}`}>
                <RefreshCw size={14} aria-hidden />
                Not saved
            </button>
        );
    return (
        <span aria-hidden className="ml-auto inline-flex animate-appear items-center gap-1.5 text-muted">
            <LoaderCircle size={14} className="motion-safe:animate-spin" />
            Saving
        </span>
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
            <main>
                {tab === "generate" && <Generate vault={vault} snap={snap} onAddAccount={() => { go("accounts"); setAdding(true); }} onShowAccounts={() => go("accounts")} />}
                {tab === "aliases" && <Aliases vault={vault} snap={snap} />}
                {tab === "accounts" && <Accounts key={String(adding)} vault={vault} snap={snap} adding={adding} onDone={adding ? () => go("generate") : undefined} />}
                {tab === "settings" && <Settings vault={vault} snap={snap} onLock={onLock} />}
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
