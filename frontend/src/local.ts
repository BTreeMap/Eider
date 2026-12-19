// Preferences kept on this device only. Storage can be unavailable; a lost preference only costs a default.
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
