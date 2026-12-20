import { test } from "node:test";
import assert from "node:assert/strict";
import { address, apply, emptyLog, fold, iv, overlay, parsePatch, SCHEMA, signIn, username, view, type Patch } from "./vault.ts";

const quiet = address("quiet-river")!;
const alice = username("alice")!;
const create: Patch = { alias: quiet, set: { account: alice, created: 1, label: "github.com", active: true } };
const shown = (...rows: Patch[]) => {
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
    const s = shown(create, { alias: quiet, set: { label: "GitHub" } }, { alias: quiet, set: { notes: "work" } }, { alias: quiet, set: { active: false } });
    assert.deepEqual(s.aliases.get(quiet), { address: quiet, account: alice, created: 1, label: "GitHub", notes: "work", active: false, archived: false });
});

test("an alias keeps its first account and creation time", () => {
    const s = shown(create, { alias: quiet, set: { account: username("bob")!, created: 2, label: "x" } });
    const a = s.aliases.get(quiet)!;
    assert.deepEqual([a.account, a.created, a.label], [alice, 1, "x"]);
});

test("an item appears only once it is complete, with defaults for the rest", () => {
    assert.equal(shown({ alias: quiet, set: { label: "early" } }).aliases.size, 0, "a change without its creation stays hidden");
    assert.equal(shown({ account: alice, set: { archived: true } }).accounts.size, 0, "an account needs a token");
    const s = shown({ alias: quiet, set: { label: "early" } }, { alias: quiet, set: { account: alice, created: 5 } }, { account: alice, set: { token: "t" } });
    assert.deepEqual(s.aliases.get(quiet), { address: quiet, account: alice, created: 5, label: "early", notes: "", active: null, archived: false });
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t", email: "", label: "", archived: false });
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
    const s = shown(signIn(fresh), { account: alice, set: { archived: true } }, signIn({ ...fresh, token: "t3", email: "" }));
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t3", email: "a@b.c", label: "", archived: true });
});

test("aliases and accounts archive independently; archiving changes no other field", () => {
    const s = shown(create, { account: alice, set: { token: "t" } }, { alias: quiet, set: { archived: true } });
    const a = s.aliases.get(quiet)!;
    assert.deepEqual([a.archived, a.label, a.active], [true, "github.com", true]);
    assert.equal(s.accounts.get(alice)!.archived, false);
    const back = shown(create, { alias: quiet, set: { archived: true } }, { alias: quiet, set: { archived: false } }, { account: alice, set: { token: "t", archived: true } });
    assert.equal(back.aliases.get(quiet)!.archived, false, "newest wins, and the account's archive leaves it alone");
    assert.equal(parsePatch(JSON.stringify({ alias: quiet, set: { archived: "yes" } })), null);
});

test("account notes live in label and survive signing in again", () => {
    const s = shown({ account: alice, set: { token: "t", label: "Device: ArkPadR" } }, signIn({ username: alice, token: "t2", email: "" }));
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t2", email: "", label: "Device: ArkPadR", archived: false });
    assert.deepEqual(parsePatch(JSON.stringify({ account: alice, set: { label: "Work" } })), { account: alice, set: { label: "Work" } });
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
    const log = emptyLog();
    const one: Patch = { alias: quiet, set: { label: "one" } };
    const two: Patch = { alias: quiet, set: { label: "two" } };
    assert.deepEqual([...fold(log, [["create", create], ["one", one], ["two", two]]).aliases.keys()], [quiet]);
    assert.equal(fold(log, [["one", one]]).aliases.size, 0, "a late copy of one changes nothing, so two stays newest");
    assert.equal(view(log).aliases.get(quiet)!.label, "two");
    assert.deepEqual(log.aliases.get(quiet)!.ivs, ["create", "one", "two"]);
    assert.equal(fold(log, [["bad", null]]).aliases.size, 0, "a row that does not parse changes nothing");
});

test("a row's IV is its first 16 characters", () => {
    assert.equal(iv({ ciphertext: "0123456789abcdefrest" }), "0123456789abcdef");
});

test("the schema names every known field, so a new field rebuilds stored folds", () => {
    assert.equal(SCHEMA, "account:token,email,label,archived;alias:account,created,label,notes,active,archived");
});
