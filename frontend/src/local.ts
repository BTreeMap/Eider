import { addRecent, parseRecent, recentFor, type Recent } from "./lib/recent.ts";

// Never synced. Without storage defaults apply.
export function recall(key: string): string | null {
    try {
        return localStorage.getItem(`eider.${key}`);
    } catch {
        return null;
    }
}

export function remember(key: string, value: string): void {
    try {
        localStorage.setItem(`eider.${key}`, value);
    } catch {
        // Default is fine.
    }
}

export function forget(key: string): void {
    try {
        localStorage.removeItem(`eider.${key}`);
    } catch {
        // Nothing stored, nothing to forget.
    }
}

// On unless turned off.
export type Switch = "stay" | "prompt" | "sites" | "archive";
export const isOn = (s: Switch) => recall(s) !== "off";
export const setOn = (s: Switch, on: boolean) => remember(s, on ? "on" : "off");

// Turned in other tab. Returns unsubscribe.
export function watch(s: Switch, onChange: (on: boolean) => void): () => void {
    const listener = (e: StorageEvent) => {
        if (e.key === `eider.${s}`) onChange(e.newValue !== "off");
    };
    addEventListener("storage", listener);
    return () => removeEventListener("storage", listener);
}

// Stored only while "Stay unlocked" is on, else in memory. Lock clears it, other user too.
let visit: Recent | null = null;
const current = () => (isOn("stay") ? parseRecent(recall("recent")) : visit);

export const recent = (user: string) => recentFor(current(), user);

export function noteRecent(user: string, address: string): string[] {
    const next = addRecent(current(), user, address);
    if (isOn("stay")) remember("recent", JSON.stringify(next));
    else visit = next;
    return next.addresses;
}

export function clearRecent(except?: string): void {
    if (except !== undefined && current()?.user === except) return;
    forget("recent");
    visit = null;
}
