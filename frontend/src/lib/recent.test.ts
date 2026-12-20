import { test } from "node:test";
import assert from "node:assert/strict";
import { addRecent, parseRecent, recentFor, type Recent } from "./recent.ts";

test("Recent keeps the last three addresses made here, newest first, for one user", () => {
    let r: Recent | null = null;
    for (const a of ["a", "b", "c", "d"]) r = addRecent(r, "u1", a);
    assert.deepEqual(recentFor(r, "u1"), ["d", "c", "b"]);
    r = addRecent(r, "u1", "b");
    assert.deepEqual(recentFor(r, "u1"), ["b", "d", "c"], "an address listed again moves to the top");
    assert.deepEqual(recentFor(r, "u2"), [], "another user sees nothing");
    assert.deepEqual(recentFor(addRecent(r, "u2", "x"), "u2"), ["x"], "and starts a list of their own");
});

test("a stored list reads back; anything else reads as empty", () => {
    const r = addRecent(null, "u1", "a");
    assert.deepEqual(parseRecent(JSON.stringify(r)), r);
    for (const raw of [null, "", "{", "null", '{"user":1,"addresses":[]}', '{"user":"u","addresses":"a"}', '{"user":"u","addresses":[1]}']) assert.equal(parseRecent(raw), null, String(raw));
});
