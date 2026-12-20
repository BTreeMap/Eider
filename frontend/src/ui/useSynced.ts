import { useEffect, useRef } from "react";

// For an uncontrolled field that starts at defaultValue={value}: a new value, synced from elsewhere or saved here,
// replaces what the field shows, except while it has focus, where the user's typing wins until blur saves it.
export function useSynced<T extends HTMLInputElement | HTMLTextAreaElement>(value: string) {
    const ref = useRef<T>(null);
    useEffect(() => {
        const field = ref.current;
        if (field && field !== document.activeElement) field.value = value;
    }, [value]);
    return ref;
}
