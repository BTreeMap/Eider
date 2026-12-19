import { test } from "node:test";
import assert from "node:assert/strict";
import { webAddress } from "./site.ts";

test("a pasted link keeps only its host, as typed but lowercased", () => {
    for (const [raw, want] of [
        ["GitHub.com", "github.com"],
        ["  https://www.github.com/login?next=/x#top ", "www.github.com"],
        ["user:pw@shop.example:8443/cart", "shop.example"],
        ["example.com.", "example.com"],
        ["bücher.de", "bücher.de"],
    ]) assert.equal(webAddress(raw), want, raw);
});

test("whatever a browser accepts as a host passes, single words and addresses included", () => {
    for (const host of ["github", "localhost", "td-app", "foo_bar.com", "1.2.3.4", "[::1]", "例え"]) assert.equal(webAddress(host), host);
    assert.equal(webAddress("[::1]:8080"), "[::1]");
});

test("what a browser refuses is null; empty stays empty", () => {
    for (const raw of ["my bank", "GitHub (work)", "a%zz", "foo|bar", "a^b", "a\\b", "tab\there", "del\u007f", "https://", "github.com:abc", "::1"]) assert.equal(webAddress(raw), null, raw);
    assert.equal(webAddress("   "), "");
});
