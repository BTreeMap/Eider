import { useCallback, useEffect, useState } from "react";
import { amend, move, open, shown, start } from "../lib/trail.ts";

export function useTrail<V>(first: V) {
    const [trail, setTrail] = useState(() => start(first));
    useEffect(() => {
        history.replaceState(0, "");
        const onMove = (e: PopStateEvent) => setTrail((t) => move(t, e.state));
        addEventListener("popstate", onMove);
        return () => removeEventListener("popstate", onMove);
    }, []);

    // Same functions for ever: rows that hold them do not redraw.
    const go = useCallback((view: V) => {
        history.pushState((history.state ?? 0) + 1, "");
        setTrail((t) => open(t, view));
        scrollTo(0, 0);
    }, []);
    const change = useCallback((view: V) => setTrail((t) => amend(t, view)), []);
    return { view: shown(trail), at: trail.at, go, amend: change };
}
