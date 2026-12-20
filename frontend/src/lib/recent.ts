// The Recent list: addresses made on one device, newest first, for one user at a time.
const KEEP = 3;

export interface Recent {
    user: string;
    addresses: string[];
}

export function parseRecent(raw: string | null): Recent | null {
    try {
        const r = JSON.parse(raw ?? "null");
        return typeof r?.user === "string" && Array.isArray(r.addresses) && r.addresses.every((a: unknown) => typeof a === "string") ? r : null;
    } catch {
        return null;
    }
}

export const recentFor = (r: Recent | null, user: string): string[] => (r?.user === user ? r.addresses : []);

export const addRecent = (r: Recent | null, user: string, address: string): Recent => ({
    user,
    addresses: [address, ...recentFor(r, user).filter((a) => a !== address)].slice(0, KEEP),
});
