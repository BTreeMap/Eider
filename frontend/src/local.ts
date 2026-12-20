import { addRecent, parseRecent, recentFor, type Recent } from "./lib/recent.ts";

// Preferences kept on this device only, never synced. Storage can be unavailable; a lost preference only costs a default.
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
        // The default is fine.
    }
}

export function forget(key: string): void {
    try {
        localStorage.removeItem(`eider.${key}`);
    } catch {
        // Nothing stored, nothing to forget.
    }
}

// On unless turned off: "stay" keeps the vault unlocked across reloads, "prompt" opens the passkey prompt on
// load, "sites" limits Site to web addresses when edited here, "archive" asks before archiving.
export type Switch = "stay" | "prompt" | "sites" | "archive";
export const isOn = (s: Switch) => recall(s) !== "off";
export const setOn = (s: Switch, on: boolean) => remember(s, on ? "on" : "off");

// Calls back when another tab of this browser turns the switch on or off. Returns the unsubscribe.
export function watch(s: Switch, onChange: (on: boolean) => void): () => void {
    const listener = (e: StorageEvent) => {
        if (e.key === `eider.${s}`) onChange(e.newValue !== "off");
    };
    addEventListener("storage", listener);
    return () => removeEventListener("storage", listener);
}

// The Recent list (lib/recent.ts). Stored only while Stay unlocked is on; off, it lasts the visit in memory.
// Lock and switching Stay unlocked off clear it; opening as another user drops the last user's list.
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
