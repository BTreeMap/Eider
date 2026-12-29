import { addRecent, parseRecent, recentFor, type Recent } from "./lib/recent.ts";
import type { Username } from "./lib/vault.ts";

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

// "account" = last used here, "pin" = fixed default. By place in join order, which is same for ever: name would stay readable
// after Lock.
type Choice = "account" | "pin";
type Accounts = ReadonlyMap<Username, unknown>;

export function recallAccount(choice: Choice, user: string, accounts: Accounts): Username | null {
    const kept = recall(`${choice}.${user}`);
    const place = kept && /^#(\d+)$/.exec(kept)?.[1];
    if (place) return [...accounts.keys()][Number(place)] ?? null;
    // Written as name before there were places.
    const name = [...accounts.keys()].find((name) => name === kept) ?? null;
    rememberAccount(choice, user, accounts, name);
    return name;
}

export function rememberAccount(choice: Choice, user: string, accounts: Accounts, name: Username | null): void {
    const place = [...accounts.keys()].findIndex((known) => known === name);
    if (place < 0) forget(`${choice}.${user}`);
    else remember(`${choice}.${user}`, `#${place}`);
}

// Changed in other tab. Returns unsubscribe.
function listen(key: string, onChange: (value: string | null) => void): () => void {
    const listener = (e: StorageEvent) => {
        if (e.key === `eider.${key}`) onChange(e.newValue);
    };
    addEventListener("storage", listener);
    return () => removeEventListener("storage", listener);
}

export const watch = (s: Switch, onChange: (on: boolean) => void) => listen(s, (value) => onChange(value !== "off"));

// Lock means this browser: other tabs hear of it.
export const lockAll = () => remember("locked", String(Date.now()));
export const onLocked = (onChange: () => void) => listen("locked", onChange);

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
