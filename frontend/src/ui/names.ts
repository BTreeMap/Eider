import type { Account, Alias } from "../lib/vault.ts";

export const nameOf = (a: Alias) => a.label || a.address;
export const addressOf = (a: Account) => `${a.username}@duck.com`;
export const countOf = (aliases: number) => `${aliases} ${aliases === 1 ? "alias" : "aliases"}`;
