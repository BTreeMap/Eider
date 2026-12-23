import type { Address, Username } from "../lib/vault.ts";

export type View =
    | { page: "create" }
    | { page: "aliases"; archived?: boolean; query?: string; shown?: number }
    | { page: "alias"; address: Address; writing?: boolean }
    | { page: "accounts"; archived?: boolean; adding?: boolean }
    | { page: "account"; username: Username }
    | { page: "settings" };

export type Go = (view: View) => void;

// Which tab a page belongs to.
export const TAB = { create: "create", aliases: "aliases", alias: "aliases", accounts: "accounts", account: "accounts", settings: "settings" } as const satisfies Record<View["page"], View["page"]>;
