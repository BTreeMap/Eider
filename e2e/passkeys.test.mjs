// Passkeys are the only way into a vault: they come from several managers, are renamed and removed, and prompts come to nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { Passkeys } from "./passkeys.mjs";
import { path, until } from "./world.mjs";

test("a second passkey, and one that is removed", (t) => {
  const keychain = new Passkeys(), google = new Passkeys();
  return path(t, eider({ managers: { ann: keychain, phone: google } }), async (w) => {
    const ann = await (await w.person("ann")).joins();
    await ann.signsIn("ann");
    await ann.makes("shop.example");
    await ann.goes("Settings");
    await ann.sees("This is your only passkey. Add another.");
    // nothing to remove as long as there is one
    await ann.button(/^More for /).click();
    assert.deepEqual(await ann.items(), ["Rename"]);
    await ann.pick("Rename");
    await ann.page.keyboard.type(" Keychain ");
    await ann.page.keyboard.press("Enter");
    await ann.row("Keychain").waitFor();
    await ann.choose("Keychain", "Rename");
    await ann.page.keyboard.type("nonsense");
    await ann.page.keyboard.press("Escape");
    await ann.row("Keychain").waitFor();
    await ann.choose("Keychain", "Rename");
    await ann.page.keyboard.insertText("x".repeat(201));
    await ann.page.keyboard.press("Enter");
    await ann.sees(/too long$/);
    // same manager cannot hold two
    await ann.press("Add passkey");
    await ann.sees("Provider already in use");
    keychain.picks = google;
    await ann.press("Add passkey");
    await until(async () => (await ann.rows()).length === 2);
    assert.equal(await ann.page.getByText("This is your only passkey").count(), 0);
    await ann.saved();

    // device that has only new one opens same vault
    const phone = await (await w.person("phone")).unlocks();
    await phone.agrees();
    await phone.goes("Settings");
    await phone.choose("Keychain", "Remove");
    await phone.sees("Remove Keychain?");
    await phone.page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await until(async () => (await phone.rows()).some(([name, line]) => name === "Keychain" && line.startsWith("Removed ")));
    await phone.sees("This is your only passkey. Add another.");
    // removed one opens nothing, and says so; other one still does
    w.judge.expect("401 POST /api/v1/login/finish");
    await ann.locks();
    keychain.picks = undefined;
    await ann.press("Unlock");
    await ann.sees("Unknown passkey");
    keychain.picks = google;
    await ann.press("Unlock");
    await ann.isIn();
    await ann.agrees();
  });
});

test("a prompt that is answered too late", (t) => {
  // one passkey on two devices
  const onLaptop = new Passkeys(), onPhone = Object.assign(new Passkeys(), { all: onLaptop.all });
  return path(t, eider({ managers: { ann: onLaptop, phone: onPhone } }), async (w) => {
    const ann = await (await w.person("ann")).joins();
    await ann.locks();
    onLaptop.answers = "later";
    await ann.press("Unlock");
    await until(() => onLaptop.asked === 2);
    await (await w.person("phone")).unlocks();
    w.judge.expect("400 POST /api/v1/login/finish");
    onLaptop.answers = "yes";
    await ann.sees("Passkey prompt timed out");
    await ann.press("Unlock");
    await ann.isIn();
  });
});

test("prompts that come to nothing", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), { manager } = ann;
  await ann.signsIn("ann");
  await ann.locks();
  // closed: nothing to say, button stays
  manager.answers = "no";
  await ann.press("Unlock");
  await until(async () => !(await ann.button("Unlock").isDisabled()));
  assert.equal(await ann.page.locator(".gate [role=alert], .gate .note").count(), 0);
  // browser that shows no prompt at all: nobody could know why nothing happens
  manager.answers = "never";
  await ann.press("Unlock");
  await ann.sees("No passkey prompt");
  manager.answers = "yes";
  // page asks by itself where somebody was in before, but Safari wants to be touched first
  await ann.press("Unlock");
  await ann.isIn();
  await ann.goes("Settings");
  await ann.page.getByRole("switch", { name: "Stay unlocked" }).click();
  let asked = manager.asked;
  await ann.page.reload();
  await ann.isIn();
  assert.equal(manager.asked, asked + 1);
  manager.needsPress = true;
  await ann.page.reload();
  await until(() => manager.asked === asked + 2);
  await until(async () => !(await ann.button("Unlock").isDisabled()));
  await ann.rests();
  assert.equal(await ann.page.locator(".gate [role=alert], .gate .note").count(), 0);
  await ann.press("Unlock");
  await ann.isIn();
  manager.needsPress = false;
  // tab that opened behind others waits until somebody looks at it
  asked = manager.asked;
  const behind = await ann.tab();
  await behind.page.addInitScript(() => Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }));
  await behind.open();
  await behind.button("Unlock").waitFor();
  assert.equal(manager.asked, asked);
  await behind.becomes("visible");
  await behind.isIn();
  assert.equal(manager.asked, asked + 1);
  await behind.page.close();
  // or not at all, for who does not want it
  await ann.goes("Settings");
  await ann.page.getByRole("switch", { name: "Ask for a passkey on open" }).click();
  asked = manager.asked;
  await ann.page.reload();
  await ann.isOut();
  assert.equal(manager.asked, asked);
}));

test("managers that keep their secrets", (t) => path(t, eider(), async (w) => {
  // gives a key at sign-in only: second prompt, and vault is there
  const ann = await w.person("ann");
  ann.manager.prf = "at sign-in";
  await ann.joins();
  assert.equal(ann.manager.asked, 2);
  await ann.signsIn("ann");
  await ann.locks();
  await ann.press("Unlock");
  await ann.isIn();
  await ann.agrees();
  // gives none: no vault that nobody could open
  const joe = await w.person("joe");
  joe.manager.prf = "never";
  await joe.open();
  await joe.press("New vault");
  await joe.field("Invite").fill(await w.invites());
  await joe.press("Create vault");
  await joe.sees("Provider lacks WebAuthn PRF");
  assert.equal(joe.manager.asked, 1);
  assert.equal(w.judge.users.size, 1);
}));

test("what a browser keeps", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), { manager } = ann;
  await ann.signsIn("ann");
  await ann.makes("shop.example");
  await ann.saved();
  const secrets = /shop\.example|\bann\b|"token"|example\.org|@duck\.com/;
  // unlocked for a month: list, and keys that nobody can take out
  assert.match(await ann.kept(), secrets);
  assert.deepEqual((await ann.kept()).match(/AES-\w+, \w+/g).sort(), ["AES-GCM, fixed", "AES-KW, fixed"]);
  const asked = manager.asked;
  await ann.page.reload();
  await ann.isIn();
  assert.equal(manager.asked, asked);
  // not on this computer
  const beside = await ann.tab();
  await beside.open();
  await beside.isIn();
  await ann.goes("Settings");
  await ann.page.getByRole("switch", { name: "Stay unlocked" }).click();
  await until(async () => !secrets.test(await ann.kept()));
  await ann.makes("news.example");
  await ann.saved();
  // tab that is open beside it reads and saves on, and keeps nothing either
  await beside.opens("shop.example");
  await beside.field("Notes").fill("size 42");
  await beside.goes("Aliases");
  await beside.saved();
  await beside.agrees();
  assert.doesNotMatch(await ann.kept(), secrets);
  await beside.page.close();
  const again = async () => {
    await ann.page.reload();
    await ann.isIn();
    await ann.agrees();
  };
  // closed in the middle of switching it off: list is still there
  const closed = async () => {
    const stay = ann.page.getByRole("switch", { name: "Stay unlocked" });
    await ann.goes("Settings");
    await stay.click();
    await ann.page.reload();
    await ann.isIn();
    await until(async () => secrets.test(await ann.kept()));
    await ann.page.evaluate(() => localStorage.setItem("eider.stay", "off"));
    await again();
  };
  for (const look of [() => {}, again, closed, () => ann.locks()]) {
    await look();
    const kept = await ann.kept();
    assert.doesNotMatch(kept, secrets);
    assert.doesNotMatch(kept, /AES|news/);
  }
}));
