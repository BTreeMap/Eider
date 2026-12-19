import { test } from "node:test";
import assert from "node:assert/strict";
import { address, apply, emptyLog, firstArrivals, overlay, parsePatch, signIn, username, view, type Patch } from "./vault.ts";

const quiet = address("quiet-river")!;
const alice = username("alice")!;
const create: Patch = { alias: quiet, set: { account: alice, created: 1, label: "github.com", active: true } };
const fold = (...rows: Patch[]) => {
    const log = emptyLog();
    for (const r of rows) apply(log, r);
    return view(log);
};

test("usernames and addresses are normalized and validated", () => {
    assert.equal(username(" Alice@duck.com "), "alice");
    assert.equal(username("al-ice"), null);
    assert.equal(username("joe_fang"), "joe_fang", "DuckDuckGo's extension accepts underscores in usernames");
    assert.equal(address("joe_fang"), null, "generated aliases never hold one");
    assert.equal(address("Quiet-River"), "quiet-river@duck.com");
    assert.equal(address("quiet-river@duck.com"), "quiet-river@duck.com");
    assert.equal(address("bad local"), null);
});

test("each field takes its latest value, so edits to different fields both survive", () => {
    const s = fold(create, { alias: quiet, set: { label: "GitHub" } }, { alias: quiet, set: { notes: "work" } }, { alias: quiet, set: { active: false } });
    assert.deepEqual(s.aliases.get(quiet), { address: quiet, account: alice, created: 1, label: "GitHub", notes: "work", active: false, archived: false });
});

test("an alias keeps its first account and creation time", () => {
    const s = fold(create, { alias: quiet, set: { account: username("bob")!, created: 2, label: "x" } });
    const a = s.aliases.get(quiet)!;
    assert.deepEqual([a.account, a.created, a.label], [alice, 1, "x"]);
});

test("an item appears only once it is complete, with defaults for the rest", () => {
    assert.equal(fold({ alias: quiet, set: { label: "early" } }).aliases.size, 0, "a change without its creation stays hidden");
    assert.equal(fold({ account: alice, set: { archived: true } }).accounts.size, 0, "an account needs a token");
    const s = fold({ alias: quiet, set: { label: "early" } }, { alias: quiet, set: { account: alice, created: 5 } }, { account: alice, set: { token: "t" } });
    assert.deepEqual(s.aliases.get(quiet), { address: quiet, account: alice, created: 5, label: "early", notes: "", active: null, archived: false });
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t", email: "", notes: "", archived: false });
});

test("pending saves win over server rows without changing them", () => {
    const base = emptyLog();
    apply(base, create);
    const shown = view(overlay(base, [null, { alias: quiet, set: { label: "pending" } }]));
    assert.equal(shown.aliases.get(quiet)!.label, "pending");
    assert.equal(view(base).aliases.get(quiet)!.label, "github.com");
});

test("signing in sends fresh credentials only", () => {
    const fresh = { username: alice, token: "t2", email: "a@b.c" };
    assert.deepEqual(signIn(fresh), { account: alice, set: { token: "t2", email: "a@b.c" } });
    assert.deepEqual(signIn({ ...fresh, email: "" }), { account: alice, set: { token: "t2" } }, "an unknown email keeps the known one");
    const s = fold(signIn(fresh), { account: alice, set: { archived: true } }, signIn({ ...fresh, token: "t3", email: "" }));
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t3", email: "a@b.c", notes: "", archived: true });
});

test("aliases and accounts archive independently; archiving changes no other field", () => {
    const s = fold(create, { account: alice, set: { token: "t" } }, { alias: quiet, set: { archived: true } });
    const a = s.aliases.get(quiet)!;
    assert.deepEqual([a.archived, a.label, a.active], [true, "github.com", true]);
    assert.equal(s.accounts.get(alice)!.archived, false);
    const back = fold(create, { alias: quiet, set: { archived: true } }, { alias: quiet, set: { archived: false } }, { account: alice, set: { token: "t", archived: true } });
    assert.equal(back.aliases.get(quiet)!.archived, false, "newest wins, and the account's archive leaves it alone");
    assert.equal(parsePatch(JSON.stringify({ alias: quiet, set: { archived: "yes" } })), null);
});

test("an account's notes are its own field; signing in again keeps them", () => {
    const s = fold({ account: alice, set: { token: "t" } }, { account: alice, set: { notes: "ArkPadR" } }, signIn({ username: alice, token: "t2", email: "" }));
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t2", email: "", notes: "ArkPadR", archived: false });
    const old = fold({ account: alice, set: { token: "t", label: "Work" } });
    assert.equal(old.accounts.get(alice)!.notes, "", "an old display name never shows up as notes");
});

test("stored rows with the retired account name still read", () => {
    const old = parsePatch(JSON.stringify({ account: alice, set: { token: "t", email: "a@b.c", label: "alice" } }));
    assert.deepEqual(old, { account: alice, set: { token: "t", email: "a@b.c" } });
    assert.deepEqual(fold(old!).accounts.get(alice), { username: alice, token: "t", email: "a@b.c", notes: "", archived: false });
    assert.deepEqual(parsePatch(JSON.stringify({ account: alice, set: { label: "Work" } })), { account: alice, set: {} }, "a name-only edit changes nothing");
});

test("a row is accepted whole or skipped whole", () => {
    const row = (v: unknown) => parsePatch(JSON.stringify(v));
    assert.deepEqual(row(create), create);
    assert.deepEqual(row({ alias: quiet, set: { label: "x", pinned: true } }), { alias: quiet, set: { label: "x" } }, "unknown fields are ignored");
    assert.equal(row({ alias: quiet, set: { label: 1 } }), null, "a known field with the wrong type");
    assert.equal(row({ alias: quiet, set: { label: "x", created: "1" } }), null, "one bad field skips the row");
    assert.equal(row({ alias: quiet, set: { account: "Alice" } }), null, "identities must be canonical");
    assert.equal(row({ alias: "Quiet-River@duck.com", set: {} }), null);
    assert.equal(row({ alias: quiet, account: alice, set: {} }), null, "exactly one item");
    assert.equal(row({ note: "x", set: {} }), null, "unknown item kinds are skipped");
    assert.equal(row({ alias: quiet, set: [] }), null);
    assert.equal(row({ alias: quiet }), null);
    assert.equal(parsePatch("null"), null);
    assert.equal(parsePatch("{"), null);
});

test("a save posted twice counts only where it first arrived", () => {
    const save = (iv: string, rest: string) => ({ ciphertext: iv.padEnd(16, "A") + rest });
    const [v1, v2] = [save("first", "label-one"), save("second", "label-two")];
    const seen = new Set<string>();
    assert.deepEqual(firstArrivals([v1, v2], seen), [v1, v2]);
    assert.deepEqual(firstArrivals([v1, save("third", "x")], seen), [save("third", "x")], "a late copy of v1 is ignored, so v2 stays newest");
    assert.deepEqual(firstArrivals([v1], new Set()), [v1], "a fresh set starts over, as after a reset");
});
