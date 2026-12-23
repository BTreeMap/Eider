import assert from "node:assert/strict";
import { test } from "node:test";
import { amend, move, open, shown, start } from "./trail.ts";

test("back returns to a screen as it was left", () => {
    const list = amend(start("list"), "list, searched");
    const alias = open(list, "alias");
    assert.equal(shown(alias), "alias");
    assert.equal(shown(move(alias, 0)), "list, searched");
    assert.equal(shown(move(move(alias, 0), 1)), "alias");
});

test("opening a screen after going back drops the ones ahead", () => {
    const trail = open(move(open(open(start("a"), "b"), "c"), 1), "d");
    assert.deepEqual(trail, { views: ["a", "b", "d"], at: 2 });
});

test("a position this trail never had shows the nearest screen", () => {
    const trail = open(start("a"), "b");
    assert.equal(shown(move(trail, 7)), "b");
    assert.equal(shown(move(trail, -1)), "a");
    assert.equal(shown(move(trail, null)), "a");
});
