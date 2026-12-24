import { test } from "node:test";
import assert from "node:assert/strict";
import { SIZE } from "#kit/sizes.ts";
import { encode } from "./b64.ts";
import { newDek, sealItem } from "./crypto.ts";
import { rng } from "./fake.ts";
import { address, apply, emptyLog, Folded, fold, iv, overlong, parsePatch, searcher, signIn, username, view, type Address, type Alias, type Log, type Patch, type State, type Username } from "./vault.ts";

const quiet = address("quiet-river-stone")!;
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
    assert.equal(address("Quiet-River-Stone"), "quiet-river-stone@duck.com");
    assert.equal(address("quiet-river-stone@duck.com"), "quiet-river-stone@duck.com");
    assert.equal(address("bad local"), null);
});

test("each field takes its latest value, so edits to different fields both survive", () => {
    const s = shown(create, { alias: quiet, set: { label: "GitHub" } }, { alias: quiet, set: { notes: "work" } }, { alias: quiet, set: { active: false } });
    assert.deepEqual(s.aliases.find((a) => a.address === quiet), { address: quiet, account: alice, created: 1, label: "GitHub", notes: "work", active: false, archived: false });
});

test("an alias keeps its first account and creation time", () => {
    const s = shown(create, { alias: quiet, set: { account: username("bob")!, created: 2, label: "x" } });
    const a = s.aliases.find((a) => a.address === quiet)!;
    assert.deepEqual([a.account, a.created, a.label], [alice, 1, "x"]);
});

test("an item appears only once it is complete, with defaults for the rest", () => {
    assert.equal(shown({ alias: quiet, set: { label: "early" } }).aliases.length, 0, "a change without its creation stays hidden");
    assert.equal(shown({ account: alice, set: { archived: true } }).accounts.size, 0, "an account needs a token");
    const s = shown({ alias: quiet, set: { label: "early" } }, { alias: quiet, set: { account: alice, created: 5 } }, { account: alice, set: { token: "t" } });
    assert.deepEqual(s.aliases.find((a) => a.address === quiet), { address: quiet, account: alice, created: 5, label: "early", notes: "", active: null, archived: false });
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t", email: "", label: "", archived: false });
});

test("lists follow server order: accounts as they joined, aliases newest first, a pending one on top", () => {
    const [zed, older, newer, pending] = [username("zed")!, address("older")!, address("newer")!, address("pending")!];
    const log = emptyLog();
    // Creation times disagree on purpose: device clocks decide nothing.
    fold(log, [["1", { account: zed, set: { token: "t" } }], ["2", { account: alice, set: { token: "t" } }], ["3", { alias: older, set: { account: alice, created: 9 } }], ["4", { alias: newer, set: { account: alice, created: 5 } }], ["5", { alias: older, set: { label: "edited" } }]], 0);
    const s = view(log, [{ alias: pending, set: { account: alice, created: 1 } }]);
    assert.deepEqual([...s.accounts.keys()], [zed, alice]);
    assert.deepEqual(s.aliases.map((a) => a.address), [pending, newer, older], "an edit keeps an item's place");
    assert.deepEqual([log.aliases.get(older)!.first, log.aliases.get(newer)!.first], [2, 3]);
});

test("pending saves win over server rows without changing them", () => {
    const base = emptyLog();
    apply(base, create);
    const shown = view(base, [null, { alias: quiet, set: { label: "pending" } }]);
    assert.equal(shown.aliases.find((a) => a.address === quiet)!.label, "pending");
    assert.equal(view(base).aliases.find((a) => a.address === quiet)!.label, "github.com");
});

test("signing in sends fresh credentials only, so the account keeps its notes and archive", () => {
    const fresh = { username: alice, token: "t2", email: "a@b.c" };
    assert.deepEqual(signIn(fresh), { account: alice, set: { token: "t2", email: "a@b.c" } });
    assert.deepEqual(signIn({ ...fresh, email: "" }), { account: alice, set: { token: "t2" } }, "an unknown email keeps the known one");
    const s = shown(signIn(fresh), { account: alice, set: { label: "Pixel", archived: true } }, signIn({ ...fresh, token: "t3", email: "" }));
    assert.deepEqual(s.accounts.get(alice), { username: alice, token: "t3", email: "a@b.c", label: "Pixel", archived: true });
});

test("an account's archive leaves its aliases as they are", () => {
    const s = shown(create, { account: alice, set: { token: "t", archived: true } });
    assert.deepEqual([s.accounts.get(alice)!.archived, s.aliases.find((a) => a.address === quiet)!.archived], [true, false]);
});

test("search matches address, site, notes and account, ignoring case", () => {
    const s = shown(create, { alias: quiet, set: { notes: "Work laptop" } });
    const search = searcher();
    for (const q of ["", "  ", " QUIET ", "github", "laptop", "alice"]) assert.equal(search(s.aliases, q).length, 1, q);
    assert.equal(search(s.aliases, "bob").length, 0);
    assert.equal(search(s.aliases, "comalice").length, 0, "no match spans two fields");
});

test("a longer query searches the last hits and finds what a full search finds", () => {
    const rand = rng(7);
    const words = ["git", "hub", "mail", "bank", "shop"];
    const pick = () => words[Math.floor(rand() * words.length)];
    let log = emptyLog();
    const aliases = () => view(log).aliases;
    for (let i = 0; i < 60; i++) apply(log, { alias: address(`a${i}`)!, set: { account: alice, created: i, label: `${pick()}${pick()}.com`, notes: pick() } });
    const search = searcher();
    let list = aliases();
    for (const q of ["g", "gi", "git", "github", "hub", "githubm", "", "m", "ma", "mai", "mail"]) {
        if (q === "") {
            // New list: last hits do not count.
            log = structuredClone(log);
            apply(log, { alias: address("new")!, set: { account: alice, created: 99, label: "github.com" } });
            list = aliases();
        }
        assert.deepEqual(search(list, q), list.filter((a) => `${a.address}\n${a.account}\n${a.label}\n${a.notes}`.includes(q)), q);
    }
});

test("a row is accepted whole or skipped whole", () => {
    const row = (v: unknown) => parsePatch(JSON.stringify(v));
    assert.deepEqual(row(create), create);
    assert.deepEqual(row({ alias: quiet, set: { label: "x", pinned: true } }), { alias: quiet, set: { label: "x" } }, "unknown fields are ignored");
    assert.equal(row({ alias: quiet, set: { label: 1 } }), null, "a known field with the wrong type");
    assert.equal(row({ alias: quiet, set: { label: "x", created: "1" } }), null, "one bad field skips the row");
    assert.equal(row({ alias: quiet, set: { account: "Alice" } }), null, "identities must be canonical");
    assert.equal(row({ alias: "Quiet-River-Stone@duck.com", set: {} }), null);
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
    assert.deepEqual([...fold(log, [["create", create], ["one", one], ["two", two]], 0).aliases.keys()], [quiet]);
    assert.equal(fold(log, [["one", one]], 3).aliases.size, 0, "a late copy of one changes nothing, so two stays newest");
    assert.equal(view(log).aliases.find((a) => a.address === quiet)!.label, "two");
    assert.deepEqual([...log.aliases.get(quiet)!.ivs], ["create", "one", "two"]);
    assert.equal(fold(log, [["bad", null]], 4).aliases.size, 0, "a row that does not parse changes nothing");
});

test("a row's IV is the one it was sealed with", async () => {
    const sealed = await sealItem(await newDek(), "u", "{}");
    assert.equal(iv({ ciphertext: encode(sealed) }), encode(sealed.subarray(0, 12)));
});

// Plain way: copy log, apply pending, list complete items in join order.
function reference(log: Log, pending: (Patch | null)[]): State {
    const all = { accounts: new Map(log.accounts), aliases: new Map(log.aliases) };
    for (const p of pending) if (p) apply(all, p);
    const s = view(emptyLog());
    for (const [username, { fields: f }] of all.accounts)
        if (f.token !== undefined) s.accounts.set(username, { username, token: f.token, email: f.email ?? "", label: f.label ?? "", archived: f.archived ?? false });
    for (const [address, { fields: f }] of all.aliases)
        if (f.account !== undefined && f.created !== undefined) {
            s.aliases.push({ address, account: f.account, created: f.created, label: f.label ?? "", notes: f.notes ?? "", active: f.active ?? null, archived: f.archived ?? false });
            s.counts.set(f.account, (s.counts.get(f.account) ?? 0) + 1);
        }
    s.aliases.reverse();
    return s;
}

test("folding page by page keeps the lists equal to building them afresh", () => {
    for (let seed = 1; seed <= 200; seed++) {
        const rand = rng(seed);
        const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
        const ids: Address[] = ["a", "b", "c", "d", "e", "f"].map((x) => address(x)!);
        const users: Username[] = ["u", "v", "w"].map((x) => username(x)!);
        // As honest clients send, plus late, repeated and broken rows.
        const patch = (): Patch | null => {
            const r = rand();
            if (r < 0.05) return null;
            if (r < 0.3) return { account: pick(users), set: rand() < 0.7 ? { token: "t" } : { label: pick(["x", "y"]), archived: rand() < 0.5 } };
            const set = rand() < 0.5 ? { account: pick(users), created: Math.floor(rand() * 9) } : {};
            return { alias: pick(ids), set: { ...set, label: pick(["x", "y", "z"]), archived: rand() < 0.3 } };
        };
        const folded = new Folded();
        const log = emptyLog();
        const rows: [string, Patch | null][] = [];
        let before: State | null = null;
        for (let page = 0; page < 8; page++) {
            const fresh = Array.from({ length: Math.floor(rand() * 4) }, (_, i): [string, Patch | null] => [rand() < 0.1 && rows.length ? pick(rows)[0] : `${seed}.${page}.${i}`, patch()]);
            const at = rows.length;
            rows.push(...fresh);
            const changed = folded.fold(fresh, at);
            fold(log, fresh, at);
            const pending = Array.from({ length: Math.floor(rand() * 3) }, patch);
            const now = folded.view(pending);
            assert.deepEqual(now, reference(log, pending), `seed ${seed} page ${page}`);
            if (before && pending.length === 0) {
                // Unchanged alias keeps its object: row does not redraw.
                const old: Map<Address, Alias> = new Map(before.aliases.map((a): [Address, Alias] => [a.address, a]));
                for (const a of now.aliases) if (!changed.aliases.has(a.address) && old.has(a.address)) assert.equal(a, old.get(a.address), `seed ${seed}`);
            }
            before = pending.length ? null : now;
        }
    }
});

test("the largest row the UI can save fits the server's 32 KiB cap", async () => {
    // Every field at cap, every character six bytes in JSON, all at once.
    const worst = (n: number) => "\u0001".repeat(n);
    const local = "a".repeat(64);
    const patch: Patch = {
        alias: address(local)!,
        set: { account: username(local)!, created: Number.MAX_SAFE_INTEGER, label: worst(SIZE.line), notes: worst(SIZE.note), active: false, archived: false },
    };
    assert.equal(overlong(patch), undefined);
    const sealed = await sealItem(await newDek(), "00000000-0000-4000-8000-000000000000", JSON.stringify(patch));
    assert.ok(sealed.length <= 32 * 1024, `${sealed.length} bytes`); // `MAX_CIPHERTEXT_LEN` in src/api/vault.rs
    assert.ok(sealed.length > 24 * 1024, "the cap leaves room, not a wide margin");
});

test("a longer one names the field", () => {
    const [account, alias] = [username("me")!, address("quiet-lake-heron")!];
    assert.equal(overlong({ account, set: { label: "a".repeat(257) } }), "The note is 1 character too long.");
    assert.equal(overlong({ alias, set: { label: "a".repeat(258) } }), "The site is 2 characters too long.");
    assert.equal(overlong({ alias, set: { notes: "a".repeat(4099) } }), "The note is 3 characters too long.");
});

test("an unchanged item keeps its display object across views", () => {
    const folded = new Folded();
    folded.fold([["1", create], ["2", { account: alice, set: { token: "t" } }], ["3", { alias: address("other")!, set: { account: alice, created: 2 } }]], 0);
    const one = folded.view();
    folded.fold([["4", { alias: quiet, set: { notes: "edited" } }]], 3);
    const two = folded.view();
    assert.equal(two.aliases[0], one.aliases[0], "the other alias");
    assert.notEqual(two.aliases[1], one.aliases[1]);
    assert.equal(two.accounts.get(alice), one.accounts.get(alice));
    assert.deepEqual([...two.counts], [[alice, 2]]);
    const pending = folded.view([{ alias: address("new")!, set: { account: alice, created: 3 } }]);
    assert.deepEqual([pending.aliases.length, pending.counts.get(alice)], [3, 3], "a pending alias counts");
    assert.equal(pending.aliases[1], two.aliases[0]);
});
