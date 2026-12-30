// Several people: each has a vault of their own, also at one computer, and behind an access proxy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BLANK, eider } from "./app.mjs";
import { Passkeys } from "./passkeys.mjs";
import { path, until } from "./world.mjs";

test("two people at one computer", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), joes = new Passkeys();
  w.judge.managers.add(joes);
  await ann.signsIn("ann");
  await ann.makes("shop.example");
  await ann.saved();
  await ann.goes("Settings");
  await ann.button(/^More for /).click();
  await ann.pick("Rename");
  await ann.page.keyboard.type("Hers");
  await ann.page.keyboard.press("Enter");
  await ann.row("Hers").waitFor();
  await ann.locks();
  // Joe comes with his phone, and has it answer for him
  ann.manager.picks = joes;
  await ann.press("New vault");
  await ann.field("Invite").fill(await w.invites());
  await ann.press("Create vault");
  await ann.isIn();
  await ann.sees("No Duck accounts yet");
  assert.doesNotMatch(await ann.kept(), /shop\.example|ann@/);
  // list of passkeys is long in coming, and nobody else's stands there meanwhile
  w.lag = 1000;
  await ann.goes("Settings");
  await ann.button("Export aliases").waitFor();
  assert.equal(await ann.page.getByText("Hers").count(), 0);
  w.lag = 0;
  await ann.row(/ passkey$/).waitFor();
  await ann.signsIn("joe");
  await ann.makes("games.example");
  await ann.saved();
  await ann.locks();
  ann.manager.picks = undefined;
  await ann.press("Unlock");
  await ann.isIn();
  await ann.agrees();
  assert.doesNotMatch(await ann.kept(), /games|joe/);
  assert.equal(w.judge.users.size, 2);
}));

test("a computer that somebody left without a word", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), joes = new Passkeys();
  w.judge.managers.add(joes);
  await ann.signsIn("ann");
  /** Closes tab, and meanwhile these databases go. */
  const closes = async (lost) => {
    await ann.page.goto(w.origin + BLANK);
    await ann.page.evaluate(async (lost) => {
      for (const { name } of await indexedDB.databases()) if (name.startsWith(lost)) await new Promise((done) => (indexedDB.deleteDatabase(name).onsuccess = done));
    }, lost);
  };
  // her session ends, and a new release keeps lists in another database
  await closes("eider-");
  assert.match(await ann.kept(), /AES/);
  ann.manager.answers = "no";
  await w.kill("SIGTERM");
  w.judge.forgets();
  await w.boot({ EIDER_SERVER_SECRET: "another secret for tests, of 32 characters or more" });
  w.judge.expect("401 GET /api/v1/items");
  const { asked } = ann.manager;
  await ann.open();
  await ann.isOut();
  assert.doesNotMatch(await ann.kept(), /AES/);
  // prompt that came by itself is over
  await until(() => ann.manager.asked > asked);
  await ann.rests();
  // browser throws all databases away: what else is hers goes once somebody else is in
  ann.manager.answers = "yes";
  await ann.press("Unlock");
  await ann.isIn();
  await ann.makes("shop.example");
  await ann.saved();
  await closes("eider");
  ann.manager.answers = "no";
  await ann.open();
  await ann.isOut();
  ann.manager.picks = joes;
  await ann.press("New vault");
  await ann.field("Invite").fill(await w.invites());
  await ann.press("Create vault");
  await ann.isIn();
  const [{ address }] = w.judge.vault(w.judge.users.keys().next().value).aliases;
  assert.ok(address && !(await ann.kept()).includes(address));
}));

test("behind an access proxy", (t) => path(t, eider({ behindAccess: true }), async (w) => {
  const ann = await (await w.person("ann")).joins();
  await ann.signsIn("ann");
  await ann.makes("shop.example");
  await ann.saved();
  // its session ends while page is open: page says so, keeps what was typed, and goes on after a reload
  w.signOutOfAccess("ann");
  await ann.opens("shop.example");
  await ann.field("Notes").fill("typed meanwhile");
  await ann.goes("Create");
  await ann.button("Not saved").waitFor();
  assert.equal(await ann.button("Not saved").getAttribute("title"), "Reload to sign in");
  await ann.field("Site").fill("news.example");
  await ann.press("Create");
  await ann.sees("Reload to sign in");
  await ann.page.reload();
  await ann.link("ann").click();
  await ann.isIn();
  await ann.saved();
  await ann.holds((vault) => vault.aliases.map((a) => a.notes), ["typed meanwhile"]);
}));
