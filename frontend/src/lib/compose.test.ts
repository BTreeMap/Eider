import { test } from "node:test";
import assert from "node:assert/strict";
import { mailto, replyAddress } from "./compose.ts";

test("reply addresses follow DuckDuckGo's format, and mailto encodes the local part", () => {
    assert.equal(replyAddress("Jane@Example.com", "quiet-river-stone"), "jane_at_example.com_quiet-river-stone@duck.com");
    assert.equal(replyAddress("jane@example.com", "quiet-river-stone@duck.com"), "jane_at_example.com_quiet-river-stone@duck.com");
    assert.equal(replyAddress("not-an-email", "x"), null);
    assert.equal(replyAddress("a@b.co", "bad local"), null);
    assert.equal(mailto("jane_at_example.com_quiet-river-stone@duck.com"), "mailto:jane_at_example.com_quiet-river-stone@duck.com");
    assert.equal(mailto(replyAddress("j+news?x#y@example.com", "quiet-river-stone")!), "mailto:j%2Bnews%3Fx%23y_at_example.com_quiet-river-stone@duck.com");
});
