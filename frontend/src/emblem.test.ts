import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the emblem is the icon", () => {
    const emblem = read("emblem.tsx");
    const [, shape] = / d="([^"]+)"/.exec(emblem) ?? [];
    const [, x, y] = /\[([\d.]+), ([\d.]+)\]/.exec(emblem) ?? [];
    const [, r] = /eye: ([\d.]+)/.exec(emblem) ?? [];
    for (const icon of [read("../icon/mark.svg"), read("../public/favicon.svg")]) {
        assert.ok(shape && icon.includes(`d="${shape}"`));
        assert.ok(icon.includes(`cx="${x}" cy="${y}" r="${r}"`));
    }
});
