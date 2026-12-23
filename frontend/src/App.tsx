import { useEffect, useState } from "react";
import { forgetAll } from "#kit/answers.ts";
import { Note } from "#kit/Note.tsx";
import { ApiError, explain } from "./api.ts";
import { kept } from "./idb.ts";
import { isOn, recall, remember, watch } from "./local.ts";
import * as session from "./session.ts";
import { Locked } from "./ui/Locked.tsx";
import { Unlocked } from "./ui/Unlocked.tsx";
import { Vault, type Keys } from "./vault.ts";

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
    // A browser that has unlocked before opens the passkey prompt on load, but not right after Lock.
    const [auto, setAuto] = useState(() => isOn("prompt") && recall("returning") === "1");

    useEffect(() => {
        void restoring.then((v) => {
            if (v) setVault(v);
            setRestored(true);
        });
    }, []);

    // Session over: expired, or user deleted. Shows only once server answers.
    useEffect(() => {
        vault?.opened.catch(() => {
            void kept.clear();
            forgetAll();
            setVault(null);
        });
    }, [vault]);

    // Stay unlocked turned off in another tab: this tab stops keeping a copy too.
    useEffect(() => vault ? watch("stay", (on) => void (on || vault.forget())) : undefined, [vault]);

    const unlock = async (keys: Keys) => {
        setError(null);
        try {
            setVault(await Vault.open(keys, isOn("stay")));
            remember("returning", "1");
            if (isOn("stay")) await kept.put(keys);
        } catch (e) {
            setError(explain(e));
        }
    };
    const lock = () => {
        vault?.lock();
        forgetAll();
        setVault(null);
        setAuto(false);
        void kept.clear();
        void session.signOut();
    };

    if (vault) return <Unlocked vault={vault} onLock={lock} />;
    if (!restored) return null;
    return <Locked onUnlock={unlock} auto={auto}>{error && <Note>{error}</Note>}</Locked>;
}
