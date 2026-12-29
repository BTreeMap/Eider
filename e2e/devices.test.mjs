// One person with several devices, tabs and moments without a network. What one of them changes, all others come to show, and
// nothing that was typed is lost.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { path, until } from "./world.mjs";

/** Laptop with a Duck account and an alias, and phone that opened same vault. */
const two = async (w) => {
  const laptop = await (await w.person("ann")).joins();
  await laptop.signsIn("ann");
  await laptop.makes("shop.example");
  await laptop.saved();
  const phone = await (await w.person("ann", { viewport: { width: 390, height: 760 }, hasTouch: true })).unlocks();
  await phone.agrees();
  return [laptop, phone];
};

test("a change on one device, seen on the other", (t) => path(t, eider(), async (w) => {
  const [laptop, phone] = await two(w);
  await laptop.makes("news.example");
  await laptop.saved();
  await phone.goes("Aliases");
  await phone.looksAway();
  await phone.lists(phone.vault.aliases.map((a) => [a.label, a.address]));
  // vault that is still on its way looks neither empty nor lost
  const tablet = await w.person("ann");
  await tablet.open();
  w.lag = 800;
  await tablet.press("Unlock");
  await tablet.isIn();
  assert.equal(await tablet.page.getByText(/No Duck accounts yet|Could not load/).count(), 0);
  w.lag = 0;
  // page that shows it, too
  await phone.opens("news.example");
  await laptop.opens("news.example");
  await laptop.field("Notes").fill("Sundays");
  await laptop.goes("Aliases");
  await laptop.saved();
  await phone.looksAway();
  await until(async () => (await phone.field("Notes").inputValue()) === "Sundays", "note of the other device");
  // row that server has, and page has not read back yet, stays on screen while another one is saved
  await phone.makes("tools.example");
  await phone.saved();
  await phone.opens("tools.example");
  w.lag = 1500;
  const told = phone.page.waitForResponse((r) => r.url().endsWith("/items") && r.request().method() === "POST");
  await phone.field("Site").fill("garden.example");
  await phone.field("Site").press("Tab");
  await told;
  await phone.page.keyboard.type("roses");
  await phone.goes("Aliases");
  for (let i = 0; i < 10; i++) assert.equal((await phone.rows())[0][0], "garden.example");
  w.lag = 0;
  await phone.agrees();
}));

test("a field that only had the focus", (t) => path(t, eider(), async (w) => {
  const [laptop, phone] = await two(w);
  await phone.opens("shop.example");
  await laptop.opens("shop.example");
  await laptop.field("Notes").fill("size 42");
  await laptop.goes("Aliases");
  await laptop.saved();
  // phone changes site, goes on to notes, and hears of the note while it stands there
  await phone.field("Site").fill("shop.example.org");
  const heard = phone.page.waitForResponse((r) => r.url().includes("/items?") && r.request().method() === "GET");
  await phone.field("Site").press("Tab");
  await heard;
  await phone.rests();
  await phone.goes("Aliases");
  await phone.saved();
  await w.judge.rest();
  assert.deepEqual(phone.vault.aliases.map(({ label, notes }) => [label, notes]), [["shop.example.org", "size 42"]]);
  // and one that somebody types in keeps what is typed, whatever comes from elsewhere
  await phone.opens("shop.example.org");
  await phone.field("Notes").fill("size 44");
  await laptop.adds([{ alias: laptop.vault.aliases[0].address, set: { notes: "size 43" } }]);
  const again = phone.page.waitForResponse((r) => r.url().includes("/items?") && r.request().method() === "GET");
  await phone.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await again;
  await phone.rests();
  assert.equal(await phone.field("Notes").inputValue(), "size 44");
  await phone.goes("Aliases");
  await phone.holds((vault) => vault.aliases[0].notes, "size 44");
}));

test("notes, however one leaves them", (t) => path(t, eider(), async (w) => {
  const [laptop, phone] = await two(w);
  const note = () => laptop.vault.aliases[0].notes;
  const writes = async (text, on = laptop) => {
    await on.opens("shop.example");
    await on.field("Notes").fill(text);
  };
  const ways = {
    "to another tab of the app": () => laptop.goes("Accounts"),
    "by the arrow": () => laptop.press("Back"),
    "by the browser's Back": () => laptop.page.goBack(),
    "to another app": () => laptop.looksAway(),
    "by Lock": async () => {
      await laptop.press("Lock");
      await laptop.isOut();
      await laptop.press("Unlock");
      await laptop.isIn();
    },
  };
  for (const [way, leave] of Object.entries(ways)) {
    await writes(way);
    await leave();
    await until(async () => (await w.judge.rest(), note() === way), `note after leaving ${way}`).catch((e) => w.judge.odd.push(e.message));
  }
  // each was one row: they stay for ever
  assert.equal(w.judge.users.values().next().value.rows.length, 2 + Object.keys(ways).length);
  // finger: field is left and button pressed in same moment
  await writes("with a finger on Lock", phone);
  const before = w.journal.length;
  await phone.button("Lock").tap();
  await phone.isOut();
  // goes out before sign-out, and nothing is read any more
  await until(async () => (await w.judge.rest(), note() === "with a finger on Lock"), "note after a tap on Lock");
  await until(() => w.journal.slice(before).some((line) => line.includes("POST /api/v1/logout")), "sign-out");
  assert.deepEqual(w.journal.slice(before).filter((line) => line.includes("GET /api/v1/items")), []);
}, 10));

test("without a network", (t) => path(t, eider(), async (w) => {
  const [laptop, phone] = await two(w);
  await phone.opens("shop.example");
  await phone.page.context().setOffline(true);
  await phone.field("Notes").fill("in the subway");
  await phone.goes("Aliases");
  await phone.button("Not saved").waitFor();
  await phone.page.context().setOffline(false);
  // by itself: nobody has to know
  await phone.button("Not saved").waitFor({ state: "detached" });
  await phone.saved();
  await laptop.unlocks();
  await laptop.page.reload();
  await laptop.opens("shop.example");
  await until(async () => (await laptop.field("Notes").inputValue()) === "in the subway", "note of the other device");
}));

test("two tabs of one browser", (t) => path(t, eider(), async (w) => {
  const [laptop] = await two(w);
  await laptop.opens("shop.example");
  w.lose(/^POST \/api\/v1\/items/);
  await laptop.field("Notes").fill("size 42");
  await laptop.goes("Aliases");
  await laptop.button("Not saved").waitFor();
  // second one finds what waits, and sends it
  const second = await laptop.tab();
  await second.unlocks();
  await second.agrees();
  await second.opens("shop.example");
  assert.equal(await second.field("Notes").inputValue(), "size 42");
  // and first one sees that nothing waits any more
  await laptop.looksAway();
  await laptop.button("Not saved").waitFor({ state: "detached" });
  await laptop.agrees();
}));

test("Lock locks this browser", (t) => path(t, eider(), async (w) => {
  const [laptop, phone] = await two(w);
  const second = await laptop.tab();
  await second.unlocks();
  await second.agrees();
  await second.opens("shop.example");
  // on a slow machine: to seal it takes longer than to see what waits
  await second.page.evaluate(() => {
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    crypto.subtle.encrypt = async (...all) => (await new Promise((done) => setTimeout(done, 300)), encrypt(...all));
  });
  await second.field("Notes").fill("typed in one tab as the other one locks");
  w.judge.expect("401 GET /api/v1/items", "401 POST /api/v1/items");
  await laptop.locks();
  await second.isOut();
  // session is over, too: cookie that somebody copied is another matter, but this browser has none
  await until(async () => (await laptop.asks("GET", "/api/v1/items"))[0] === 401, "end of the session");
  assert.doesNotMatch(await laptop.kept(), /shop\.example|duck\.com|@example/);
  // other device is another matter
  await phone.agrees();
  await laptop.press("Unlock");
  await laptop.isIn();
  await laptop.holds((vault) => vault.aliases[0].notes, "typed in one tab as the other one locks");
}));

test("in again while Lock is under way", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), second = await ann.tab();
  await second.unlocks();
  const left = ann.page.waitForResponse(/\/logout$/);
  w.lag = 1500;
  await ann.press("Lock");
  await until(() => w.journal.some((line) => line.includes("POST /api/v1/logout")));
  w.lag = 0;
  await second.isOut();
  await second.press("Unlock");
  await second.isIn();
  // late answer ends old session, not new one
  await left;
  assert.equal((await second.asks("GET", "/api/v1/items"))[0], 200);
}));
