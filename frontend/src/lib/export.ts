import { isArchived, statusText, type Account, type Alias, type Username } from "./vault.ts";

// RFC 4180: quote a field holding a comma, quote or line break, and double its quotes.
const field = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

// Every alias, one row each, without access tokens. The BOM makes Excel read UTF-8.
export function aliasesCsv(aliases: readonly Alias[], accounts: ReadonlyMap<Username, Account>): string {
    const rows = [
        ["address", "account", "label", "notes", "created", "status", "archived"],
        ...aliases.map((a) => [
            a.address,
            `${a.account}@duck.com`,
            a.label,
            a.notes,
            new Date(a.created).toISOString(),
            statusText(a.active),
            isArchived(a, accounts.get(a.account)) ? "yes" : "no",
        ]),
    ];
    return "\uFEFF" + rows.map((r) => r.map(field).join(",") + "\r\n").join("");
}
