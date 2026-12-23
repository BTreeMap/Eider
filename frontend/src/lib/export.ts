import { statusText, type Alias } from "./vault.ts";

// RFC 4180.
const field = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

// No access tokens. BOM: Excel reads UTF-8.
export function aliasesCsv(aliases: readonly Alias[]): string {
    const rows = [
        ["address", "account", "label", "notes", "created", "status", "archived"],
        ...aliases.map((a) => [
            a.address,
            `${a.account}@duck.com`,
            a.label,
            a.notes,
            new Date(a.created).toISOString(),
            statusText(a.active),
            a.archived ? "yes" : "no",
        ]),
    ];
    return "\uFEFF" + rows.map((r) => r.map(field).join(",") + "\r\n").join("");
}
