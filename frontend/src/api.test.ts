import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, explain } from "./api.ts";

const upstream = (status?: number) => explain(new ApiError(502, "upstream", status));

test("whose fault it is decides what is said of DuckDuckGo", () => {
    assert.equal(upstream(401), "Duck account signed out");
    for (const status of [400, 403, 422]) assert.equal(upstream(status), "Refused by DuckDuckGo");
    for (const status of [undefined, 302, 500, 503]) assert.equal(upstream(status), "DuckDuckGo unavailable");
    assert.equal(upstream(429), "Try again later");
});

test("a message fits one line of a phone and names no code", () => {
    const codes = ["offline", "network", "internal", "not_found", "unauthorized", "rate_limited", "ceremony", "stale", "conflict", "wrong_account", "last_passkey"];
    for (const words of [...codes.map((code) => explain(new ApiError(400, code))), explain(new DOMException("why", "InvalidStateError"))]) {
        assert.match(words, /^[A-Z][A-Za-z ]{0,24}$/);
    }
});
