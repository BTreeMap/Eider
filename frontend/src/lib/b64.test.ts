import { test } from "node:test";
import assert from "node:assert/strict";
import { random } from "./crypto.ts";
import { decode, encode } from "./b64.ts";

test("base64url round trips every length and never pads", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33]) {
        const bytes = random(n);
        assert.deepEqual(decode(encode(bytes)), bytes);
        assert.doesNotMatch(encode(bytes), /[+/=]/);
    }
});
