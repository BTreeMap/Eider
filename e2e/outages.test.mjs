// What a person has when something between them, their vault and DuckDuckGo breaks: an answer, the database, the server, or
// DuckDuckGo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { path, until } from "./world.mjs";

const works = async (w, ...sites) => {
  const ann = await (await w.person("ann")).joins();
  await ann.signsIn("ann");
  for (const site of sites) await ann.makes(site);
  await ann.saved();
  return ann;
};
const notes = (vault) => vault.aliases.map((a) => a.notes);
/** Page that is just unlocked has read and kept all that server has, and asks for nothing more. */
const anew = async (ann) => {
  await ann.locks();
  await ann.press("Unlock");
  await ann.isIn();
};

test("answers that get lost", (t) => path(t, eider(), async (w) => {
  const ann = await w.person("ann");
  // of a new vault: it is there, and its passkey opens it
  await ann.open();
  await ann.press("New vault");
  await ann.field("Invite").fill(await w.invites());
  w.lose(/^POST .*\/register\/finish/);
  await ann.press("Create vault");
  await ann.sees("No response");
  await ann.button("Unlock").last().click();
  w.lose(/^POST .*\/login\/finish/);
  await ann.press("Unlock");
  await ann.sees("No response");
  // vault that could not be read is no empty one
  w.lose(/^GET .*\/items/);
  await ann.press("Unlock");
  await ann.sees("Could not load your vault");
  await ann.press("Try again");
  await ann.sees("No Duck accounts yet");

  // of a sign-in: same passphrase is worth nothing now, so page starts over
  await ann.signsIn("ann");
  await ann.makes("shop.example");
  await ann.opens("shop.example");
  // of a change: kept here, sent again, and counted once
  for (const [i, isSilent] of [false, true].entries()) {
    w.lose(/^POST .*\/items/, { isSilent });
    await ann.field("Notes").fill(`note ${i}`);
    await ann.field("Site").focus();
    if (await ann.button("Not saved").waitFor({ timeout: 2000 }).then(() => true, () => false)) await ann.press("Not saved");
    await ann.saved();
    await ann.holds(notes, [`note ${i}`]);
  }
  // of a list: old one stands, and page says so
  await anew(ann);
  await ann.opens("shop.example");
  w.lose(/^GET .*\/items/);
  await ann.field("Notes").fill("note 2");
  await ann.goes("Aliases");
  await ann.button("Not synced").waitFor();
  assert.equal(await ann.button("Not synced").getAttribute("title"), "No response");
  await ann.press("Not synced");
  await ann.saved();
  await ann.agrees();
  // of DuckDuckGo's word: whether it is off is not known, until somebody asks again
  await ann.goes("Aliases");
  w.lose(/^POST .*\/status/);
  await ann.choose("shop.example", "Deactivate");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await ann.sees("No response");
  await ann.choose("shop.example", "Deactivate");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await ann.lists([["shop.example", "Inactive"]]);
  await ann.saved();
  // of the key that calls to DuckDuckGo are sealed to, which a page asks for once
  await ann.page.reload();
  await ann.isIn();
  w.lose(/^GET .*\/seal-key/);
  await Promise.all([ann.page.waitForEvent("requestfailed"), ann.field("Site").fill("news.example")]);
  await ann.rests();
  w.lose(/^GET .*\/seal-key/);
  await ann.press("Create");
  await ann.sees("No response");
  await ann.press("Create");
  await ann.button("Create another").waitFor();
  // passkeys
  await ann.goes("Settings");
  w.lose(/^POST .*\/rename/);
  await ann.button(/^More for /).click();
  await ann.pick("Rename");
  await ann.page.keyboard.type("Keychain");
  await ann.page.keyboard.press("Enter");
  await ann.sees("No response");
  await ann.row("Keychain").waitFor();
  // of list of passkeys: what was there stays, and where nothing was, one can ask again
  await ann.goes("Create");
  await ann.waits(4);
  w.lose(/^GET .*\/credentials/, { always: true });
  await ann.goes("Settings");
  await ann.sees("No response");
  await ann.row("Keychain").waitFor();
  await ann.page.reload();
  await ann.goes("Settings");
  await ann.sees("No response");
  w.loseNothing();
  await ann.press("Try again");
  await ann.row("Keychain").waitFor();
  // answer that takes long: after a moment page says that it waits
  await ann.opens("shop.example");
  w.lag = 3000;
  await ann.field("Notes").fill("note 3");
  await ann.goes("Aliases");
  await ann.page.getByRole("img", { name: "Saving" }).waitFor();
  w.lag = 0;
  await ann.saved();
}));

test("something in between that answers for the server", (t) => path(t, eider(), async (w) => {
  const ann = await works(w, "shop.example");
  await ann.opens("shop.example");
  // page of a proxy that wants a sign-in, and calls that a success
  let isOver = true;
  await ann.page.route("**/api/v1/items*", (route) => (isOver ? route.fulfill({ status: 200, contentType: "text/html", body: "<html>Sign in" }) : route.continue()));
  await ann.field("Notes").fill("typed behind a proxy");
  await ann.goes("Aliases");
  await ann.button("Not saved").waitFor();
  assert.equal(await ann.button("Not saved").getAttribute("title"), "No response");
  isOver = false;
  await ann.press("Not saved");
  await ann.saved();
  await ann.holds(notes, ["typed behind a proxy"]);
}));

test("a database that goes away and comes back", (t) => path(t, eider(), async (w) => {
  const ann = await works(w, "shop.example");
  await anew(ann);
  w.judge.mayFail = true;
  w.judge.expect("500 ", "internal", "error occurred while testing the connection");
  await ann.opens("shop.example");
  w.cutDatabase();
  await ann.field("Notes").fill("while it was away");
  await ann.goes("Aliases");
  await ann.button("Not saved").waitFor();
  // list is there all the same, also after a reload
  await ann.page.reload();
  await ann.isIn();
  await ann.goes("Aliases");
  await ann.row("shop.example").waitFor();
  await ann.button("Not saved").waitFor();
  w.mendDatabase();
  await ann.press("Not saved");
  await ann.holds(notes, ["while it was away"]);
}));

test("a server that is killed", (t) => path(t, eider(), async (w) => {
  const ann = await works(w, "shop.example");
  await ann.opens("shop.example");
  await w.kill();
  await ann.field("Notes").fill("while it was dead");
  await ann.goes("Create");
  await ann.button("Not saved").waitFor();
  await ann.field("Site").fill("news.example");
  await ann.press("Create");
  await ann.sees("No response");
  assert.equal(await ann.field("Site").inputValue(), "news.example");
  await w.boot();
  await ann.press("Create");
  await ann.button("Create another").waitFor();
  await ann.saved();
  await ann.holds(notes, ["", "while it was dead"]);
  await ann.agrees();
}));

test("a server that got another secret", (t) => path(t, eider(), async (w) => {
  const ann = await works(w, "shop.example");
  await ann.opens("shop.example");
  await w.kill("SIGTERM");
  w.judge.forgets();
  await w.boot({ EIDER_SERVER_SECRET: "another secret for tests, of 32 characters or more" });
  // every session is over: page locks, and note goes out once vault is open again
  w.judge.expect("401 ");
  await ann.field("Notes").fill("typed too late");
  await ann.goes("Aliases");
  await ann.isOut();
  await ann.sees("Your session has ended");
  assert.doesNotMatch(await ann.kept(), /shop\.example|typed/);
  await ann.press("Unlock");
  await ann.isIn();
  await ann.saved();
  await ann.holds(notes, ["typed too late"]);
  // what is sealed to server is sealed with its new key, once page has heard of it
  w.judge.expect("400 POST /api/v1/ddg/generate");
  await ann.makes("news.example");
  await ann.saved();
  await ann.agrees();
  // whichever request hears first that session is over: page locks
  await ann.goes("Create");
  await w.kill("SIGTERM");
  w.judge.forgets();
  await w.boot({ EIDER_SERVER_SECRET: "a third secret for tests, of 32 characters or more" });
  await ann.field("Site").fill("tools.example");
  await ann.press("Create");
  await ann.isOut();
  await ann.sees("Your session has ended");
}));

test("DuckDuckGo in trouble", (t) => path(t, eider(), async (w) => {
  const { duck } = w, ann = await works(w, "shop.example");
  w.judge.expect("502 POST /api/v1/ddg/", "ddg transport");
  await ann.goes("Create");
  await ann.field("Site").fill("news.example");
  for (const [how, words] of [[500, "DuckDuckGo unavailable"], [429, "Try again later"], [403, "Refused by DuckDuckGo"], ["words", "DuckDuckGo unavailable"]]) {
    duck.fails(/^POST /, how);
    await ann.press("Create");
    await ann.sees(words);
    assert.equal(await ann.field("Site").inputValue(), "news.example");
  }
  // alias that is made and never told of stays with DuckDuckGo: nobody can ask for it again
  duck.fails(/^POST /, "nothing");
  await ann.press("Create");
  await ann.sees("DuckDuckGo unavailable");
  // signed out over there
  duck.revokes("ann");
  await ann.press("Create");
  await ann.sees("Duck account signed out");
  await ann.goes("Aliases");
  await ann.choose("shop.example", "Deactivate");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await ann.sees("Duck account signed out");
  await ann.signsIn("ann");
  await ann.goes("Aliases");
  await ann.choose("shop.example", "Deactivate");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Deactivate" }).click();
  await ann.lists([["shop.example", "Inactive"]]);
  // alias that is not on this account any more
  const [one] = duck.addresses.values();
  one.account = "joe";
  await ann.choose("shop.example", "Reactivate");
  await ann.lists([["shop.example", "Not on account"]]);
  await ann.button(/^More for /, ann.row("shop.example")).click();
  assert.deepEqual(await ann.items(), ["Write", "Edit", "Archive"]);
  await ann.saved();
}));

test("more calls than DuckDuckGo should get", (t) => path(t, eider(), async (w) => {
  const ann = await works(w);
  w.judge.expect("429 POST /api/v1/ddg/");
  const asks = () => ann.page.evaluate(async () => (await fetch("/api/v1/ddg/loginlink", { method: "POST", headers: { "content-type": "application/json" }, body: '{"username":"ann"}' })).status);
  const all = await Promise.all(Array.from({ length: 40 }, asks));
  const passed = all.filter((status) => status === 204).length;
  // 30 at once, less those of sign-in, and one every two seconds
  assert.ok(passed >= 27 && passed <= 31, `${passed} went through`);
  assert.equal(all.filter((status) => status === 429).length, 40 - passed);
  // next one may be free by now, and then that is taken, too
  await until(async () => {
    await ann.goes("Create");
    await ann.field("Site").fill("shop.example");
    await ann.press("Create");
    await ann.rests();
    return ann.page.getByText("Try again in a minute", { exact: true }).isVisible();
  }, "a refusal");
}));
