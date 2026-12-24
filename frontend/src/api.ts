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

    // DuckDuckGo turned down what was sent. 429 is about how often.
    get isRefused(): boolean {
        return this.upstream !== undefined && this.upstream >= 400 && this.upstream < 500 && this.upstream !== 429;
    }
}

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // Offline, blocked or proxy sign-in expired: browsers word it differently.
    const res = await fetch(`/api/v1${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => {
        throw new ApiError(0, "offline");
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? (res.status < 500 ? "network" : "offline"), data.upstream_status);
    return data as T;
}

export function explain(e: unknown): string {
    if (e instanceof ApiError) {
        if (e.code === "upstream") {
            if (e.upstream === 401) return "Duck account signed out";
            if (e.upstream === 429) return "Try again later";
            return e.isRefused ? "Refused by DuckDuckGo" : "DuckDuckGo unavailable";
        }
        const known: Record<string, string> = {
            offline: "No response",
            unauthorized: "Your session has ended",
            rate_limited: "Try again in a minute",
            ceremony: "Passkey prompt timed out",
            stale: "Device clock is wrong",
            conflict: "Passkey already added",
            wrong_account: "Passkey for another vault",
            last_passkey: "Add another passkey first",
        };
        return known[e.code] ?? "Request failed";
    }
    if (e instanceof DOMException) {
        if (e.name === "InvalidStateError") return "Provider already in use";
        console.error(e);
        return "Browser error";
    }
    return e instanceof Error ? e.message : String(e);
}
