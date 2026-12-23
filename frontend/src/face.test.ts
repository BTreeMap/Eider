import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the drawn face is the icon", () => {
    const face = read("face.tsx");
    const [, shape] = / d="([^"]+)"/.exec(face) ?? [];
    const [, x, y] = /\[([\d.]+), ([\d.]+)\]/.exec(face) ?? [];
    const [, r] = /eye: ([\d.]+)/.exec(face) ?? [];
    for (const icon of [read("../icon/mark.svg"), read("../public/favicon.svg")]) {
        assert.ok(shape && icon.includes(`d="${shape}"`));
        assert.ok(icon.includes(`cx="${x}" cy="${y}" r="${r}"`));
    }
});
