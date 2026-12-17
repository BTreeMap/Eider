import { useState } from "react";
import { explain } from "../api.ts";

export function useAction() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const run = async (fn: () => Promise<void>) => {
        setBusy(true);
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError(explain(e));
        } finally {
            setBusy(false);
        }
    };
    return { busy, error, run };
}
