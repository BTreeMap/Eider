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
    const res = await fetch(`/api/v1${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? "network", data.upstream_status);
    return data as T;
}

export function explain(e: unknown): string {
    if (e instanceof ApiError) {
        if (e.code === "upstream") {
            if (e.upstream === 401) return "DuckDuckGo rejected the token or passphrase. Sign in to the account again under Accounts.";
            return e.upstream ? `DuckDuckGo answered ${e.upstream}.` : "DuckDuckGo is unreachable.";
        }
        const known: Record<string, string> = {
            unauthorized: "The invite is not valid, or Eider locked. Unlock again.",
            rate_limited: "Too many requests to DuckDuckGo. Wait a minute.",
            ceremony: "The passkey prompt took too long. Try again.",
            stale: "Your device clock is off by more than five minutes.",
            conflict: "This passkey is already registered.",
            wrong_account: "That passkey belongs to a different Eider account.",
            last_passkey: "Keep at least one passkey. Add another before revoking this one.",
        };
        return known[e.code] ?? `Request failed (${e.code}).`;
    }
    if (e instanceof DOMException && e.name === "NotAllowedError") return "Passkey prompt was cancelled.";
    return e instanceof Error ? e.message : String(e);
}
