import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { answers, Note } from "noiseless";
import { ApiError, explain } from "./api.ts";
import { kept } from "./idb.ts";
import { isOn, lockAll, onLocked, recall, remember, watch } from "./local.ts";
import * as session from "./session.ts";
import { Locked } from "./ui/Locked.tsx";
import { Unlocked } from "./ui/Unlocked.tsx";
import { Vault, type Keys } from "./vault.ts";

// "Stay unlocked": reload opens vault with kept keys. Ended session drops them.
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

// Once per page load, before first render.
const restoring = restore();

export function App() {
    const [vault, setVault] = useState<Vault | null>(null);
    const [restored, setRestored] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Prompt on load if browser unlocked before, but not right after Lock.
    const [auto, setAuto] = useState(() => isOn("prompt") && recall("returning") === "1");

    useEffect(() => {
        void restoring.then((v) => {
            if (v) setVault(v);
            setRestored(true);
        });
    }, []);

    // Screen goes first: what is typed on it is saved as it goes.
    const close = (open: Vault, why: string | null) => {
        flushSync(() => {
            setVault(null);
            setAuto(false);
            setError(why);
        });
        answers.forget();
        void kept.clear();
        return open.lock();
    };
    const lock = () => {
        lockAll();
        const closed = vault && close(vault, null);
        void session.alone(async () => {
            await closed;
            await session.signOut().catch(() => {}); // offline: what cookie still gets is sealed
        });
    };

    useEffect(() => {
        void vault?.over.then((why) => close(vault, why));
        return vault ? onLocked(() => void close(vault, null)) : undefined;
    }, [vault]);

    // Other device may have changed it, network is back, or some request was told that session is over: vault asks itself.
    useEffect(() => {
        if (!vault) return;
        const wake = () => document.visibilityState === "visible" && void vault.wake();
        const signals: [EventTarget, string][] = [[window, "focus"], [window, "online"], [document, "visibilitychange"], [window, "unauthorized"]];
        for (const [from, what] of signals) from.addEventListener(what, wake);
        return () => signals.forEach(([from, what]) => from.removeEventListener(what, wake));
    }, [vault]);

    // Turned off in other tab: this one stops keeping too.
    useEffect(() => vault ? watch("stay", (on) => void (on || vault.forget())) : undefined, [vault]);

    const unlock = async (keys: Keys) => {
        setError(null);
        try {
            setVault(await Vault.open(keys, isOn("stay")));
            remember("returning", "1");
            await (isOn("stay") ? kept.put(keys) : kept.clear());
        } catch (e) {
            setError(explain(e));
        }
    };
    if (vault) return <Unlocked vault={vault} onLock={lock} />;
    if (!restored) return null;
    return <Locked onUnlock={unlock} auto={auto}>{error && <Note>{error}</Note>}</Locked>;
}
