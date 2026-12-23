import type { Account, Alias } from "../lib/vault.ts";

// An alias goes by its site, or by its address while it has none.
export const nameOf = (a: Alias) => a.label || a.address;
export const addressOf = (a: Account) => `${a.username}@duck.com`;
export const countOf = (aliases: number) => `${aliases} ${aliases === 1 ? "alias" : "aliases"}`;
