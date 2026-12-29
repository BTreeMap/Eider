// Whoever changes passkeys must have used one just now. A sign-in is two minutes old before it counts as old, so this takes that
// long.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { Passkeys } from "./passkeys.mjs";
import { delay, path, until } from "./world.mjs";

test("passkeys, two minutes after signing in", (t) => {
  const keychain = new Passkeys(), google = new Passkeys(), hers = new Passkeys();
  return path(t, eider({ managers: { ann: keychain, joe: hers, other: google } }), async (w) => {
    const ann = await (await w.person("ann")).joins();
    await (await w.person("joe")).joins();
    const since = Date.now();
    await ann.signsIn("ann");
    await ann.goes("Settings");
    await delay(since + 123_000 - Date.now());
    w.judge.expect("401 POST /api/v1/register/start", "400 POST /api/v1/login/finish");
    const { asked } = keychain;
    // closed, or answered with a passkey of somebody else: nothing happens, and vault stays open
    keychain.answers = "no";
    await ann.press("Add passkey");
    await until(() => keychain.asked === asked + 1);
    await until(async () => !(await ann.button("Add passkey").isDisabled()));
    keychain.answers = "yes";
    keychain.picks = hers;
    await ann.press("Add passkey");
    await ann.sees("Passkey for another vault");
    assert.equal((await ann.rows()).length, 1);
    // own one, and then new one
    keychain.picks = undefined;
    keychain.saves = google;
    await ann.press("Add passkey");
    await until(async () => (await ann.rows()).length === 2);
    await ann.saved();
    await ann.agrees();
  });
});
