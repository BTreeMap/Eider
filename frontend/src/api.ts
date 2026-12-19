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
            if (e.upstream === 401) return "DuckDuckGo signed this account out. Sign in to it again.";
            return e.upstream ? `DuckDuckGo sent an error (${e.upstream}). Try again later.` : "Can't reach DuckDuckGo.";
        }
        const known: Record<string, string> = {
            offline: "Can't reach the server.",
            unauthorized: "Your vault locked. Unlock it again.",
            rate_limited: "Too many requests. Wait a minute and try again.",
            ceremony: "The passkey prompt took too long. Try again.",
            stale: "Your device's clock is more than five minutes off. Fix it and try again.",
            conflict: "This passkey is already added.",
            wrong_account: "That passkey opens a different vault.",
            last_passkey: "Keep at least one passkey. Add another before revoking this one.",
        };
        return known[e.code] ?? `Something went wrong (${e.code}).`;
    }
    if (e instanceof DOMException && e.name === "NotAllowedError") return "The passkey prompt was cancelled.";
    return e instanceof Error ? e.message : String(e);
}
