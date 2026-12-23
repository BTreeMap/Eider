import { useEffect, useRef } from "react";

// For uncontrolled field: synced value replaces shown one, unless user types in it.
export function useSynced<T extends HTMLInputElement | HTMLTextAreaElement>(value: string) {
    const ref = useRef<T>(null);
    useEffect(() => {
        const field = ref.current;
        if (field && field !== document.activeElement) field.value = value;
    }, [value]);
    return ref;
}
