import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

// For field without a button: what was typed is saved once it is left, by blur, with its screen, or with its tab. Synced value
// replaces shown one, unless user is in it. Field that only had focus saves nothing: other device may have changed it.
export function useField<T extends HTMLInputElement | HTMLTextAreaElement>(value: string, save: (field: T) => void) {
    const ref = useRef<T>(null);
    const start = useRef(value); // shown before anything was typed
    const sent = useRef<string>(undefined);
    const leave = (field: T) => {
        if (field.value === start.current) {
            field.value = start.current = value;
            return;
        }
        save(field);
        sent.current = field.value; // save may tidy it
    };

    // Most often blur came first.
    const gone = useEffectEvent((field: T) => void (field.value === sent.current || leave(field)));
    useLayoutEffect(() => {
        const field = ref.current!;
        const hidden = () => document.visibilityState === "hidden" && gone(field);
        document.addEventListener("visibilitychange", hidden);
        return () => {
            document.removeEventListener("visibilitychange", hidden);
            gone(field);
        };
    }, []);

    useEffect(() => {
        const field = ref.current!;
        if (field.value === start.current && field !== document.activeElement) field.value = value;
        if (field.value !== value) return;
        start.current = value;
        sent.current = undefined;
    }, [value]);
    return { ref, defaultValue: value, onBlur: () => leave(ref.current!) };
}
