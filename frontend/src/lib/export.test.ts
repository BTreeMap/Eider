import { test } from "node:test";
import assert from "node:assert/strict";
import { aliasesCsv } from "./export.ts";
import { address, username, type Account, type Alias, type Username } from "./vault.ts";

const none = new Map<Username, Account>();

const alias = (over: Partial<Alias>): Alias => ({
    address: address("quiet-river")!,
    account: username("alice")!,
    created: Date.UTC(2026, 11, 17, 12, 30),
    label: "",
    notes: "",
    active: true,
    archived: false,
    ...over,
});

test("export has a header and one row per alias, in the given order", () => {
    const csv = aliasesCsv([alias({ label: "Shop" }), alias({ address: address("old-oak")!, active: false, archived: true })], none);
    assert.equal(
        csv,
        "\uFEFFaddress,account,label,notes,created,status,archived\r\n" +
            "quiet-river@duck.com,alice@duck.com,Shop,,2026-12-17T12:30:00.000Z,Active,no\r\n" +
            "old-oak@duck.com,alice@duck.com,,,2026-12-17T12:30:00.000Z,Deactivated,yes\r\n",
    );
    assert.equal(aliasesCsv([], none), "\uFEFFaddress,account,label,notes,created,status,archived\r\n");
});

test("fields with commas, quotes or line breaks are quoted", () => {
    const csv = aliasesCsv([alias({ label: 'Bob\'s "shop", online', notes: "line one\nline two", active: null })], none);
    const row = csv.split("\r\n")[1];
    assert.equal(row, `quiet-river@duck.com,alice@duck.com,"Bob's ""shop"", online","line one\nline two",2026-12-17T12:30:00.000Z,Not on account,no`);
});

test("an archived account archives its aliases in the export", () => {
    const alice = username("alice")!;
    const accounts = new Map([[alice, { username: alice, token: "t", email: "", archived: true }]]);
    assert.match(aliasesCsv([alias({})], accounts).split("\r\n")[1], /,yes$/);
});
