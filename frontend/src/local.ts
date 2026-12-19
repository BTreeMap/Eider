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
