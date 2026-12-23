export class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly upstream: number | undefined;

    constructor(status: number, code: string, upstream?: number) {
        super(code);
        this.status = status;
        this.code = code;
        this.upstream = upstream;
    }
}

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // A failed fetch (offline, blocked, or an expired proxy sign-in) has no response; each browser words it differently.
    const res = await fetch(`/api/v1${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => {
        throw new ApiError(0, "offline");
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? "network", data.upstream_status);
    return data as T;
}

export function explain(e: unknown): string {
    if (e instanceof ApiError) {
        if (e.code === "upstream") {
            if (e.upstream === 401) return "DuckDuckGo has signed this Duck account out. Sign in to it again.";
            return e.upstream ? `DuckDuckGo answered with an error (${e.upstream}). Try again later.` : "The server cannot reach DuckDuckGo. Try again later.";
        }
        const known: Record<string, string> = {
            offline: "This browser cannot reach the server. Check your connection and try again.",
            unauthorized: "Your vault is locked. Unlock it to continue.",
            rate_limited: "Too many requests. Wait a minute and try again.",
            ceremony: "The passkey prompt took too long. Try again.",
            stale: "The clock on this device is more than 5 minutes off. Correct it and try again.",
            conflict: "Your vault already has this passkey.",
            wrong_account: "This passkey unlocks another vault. Choose one that belongs to this vault.",
            last_passkey: "This is your only passkey. Add another one before you remove it.",
        };
        return known[e.code] ?? `The server refused this (${e.code}). Try again.`;
    }
    if (e instanceof DOMException && e.name === "NotAllowedError") return "The passkey prompt was closed or timed out. Try again.";
    return e instanceof Error ? e.message : String(e);
}
