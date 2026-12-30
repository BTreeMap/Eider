// Random use of Eider: two people, each with several devices, make and edit aliases while everything around them breaks. What a
// page once showed as made or changed is in the vault for ever, and all their devices end up with the same one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { INCIDENTS, wander } from "./random.mjs";
import { delay, path, until } from "./world.mjs";

const SITES = ["shop.example", "news.example", "https://bank.example/login?next=1", "SHOP.example", "b\u00fccher.example", ""];
const NOTES = ["size 42", "two\nlines", "\u65e5\u672c\u8a9e notes", "long line ".repeat(400)];
const RUBBISH = [" ", "nul\0 byte", "x".repeat(5000), "'; DROP TABLE items; --", "<b>", "my bank", "{\"alias\":1}"];
const words = (field) => [...({ Site: SITES, "Duck address": ["ann", "joe", "nobody"], Search: ["shop", "EXAMPLE", "lake"] }[field] ?? NOTES), ...RUBBISH];

/** Presses it until page goes on: server passes on one call in two seconds, after so many. */
const insists = (tab, name, next) =>
  until(async () => {
    if (await next.isVisible()) return true;
    await tab.button(name).and(tab.page.locator(".main")).click({ timeout: 3000 }).catch(() => {});
    await tab.rests();
    return next.isVisible();
  }, `what comes after ${name}`);

const comesIn = async (tab) => {
  // question or menu that is open
  if (await tab.page.locator("[role=dialog], dialog[open], [role=menu]").first().isVisible()) await tab.page.keyboard.press("Escape");
  if (!(await tab.page.locator("nav").isVisible())) {
    if (!(await tab.button("Unlock").and(tab.page.locator(".main")).isVisible())) await tab.open();
    // prompt may come by itself, too
    await insists(tab, "Unlock", tab.page.locator("nav"));
  }
  // vault that could not be read
  if (await tab.button("Try again").isVisible()) await tab.press("Try again");
};

/** What page showed as done: { vault, alias, set }. */
const shown = [];
const DEEDS = {
  async "makes an alias"(tab, choose) {
    await comesIn(tab);
    await tab.goes("Create");
    if (await tab.button("Create another").isVisible()) await tab.press("Create another");
    const site = choose.one(["shop.example", "news.example", "bank.example"]);
    await tab.field("Site").fill(site);
    await tab.press("Create");
    // not what page copies: all browsers here share one clipboard
    const address = await tab.page.locator(".made").getByText(/@duck\.com$/).innerText();
    shown.push({ tab, alias: address, set: { label: site } });
  },
  async "opens an alias"(tab, choose) {
    await comesIn(tab);
    await tab.goes("Aliases");
    const rows = tab.page.locator("li.row button.what");
    await rows.nth(choose.upTo(Math.min(8, await rows.count()))).click();
    await tab.field("Notes").waitFor();
    return tab.page.locator("h1, .head .soft").filter({ hasText: "@duck.com" }).innerText();
  },
  async "changes an alias"(tab, choose) {
    const alias = await DEEDS["opens an alias"](tab, choose), isNote = choose.may(0.6);
    const [name, field, value] = isNote ? ["notes", "Notes", choose.one(NOTES)] : ["label", "Site", choose.one(["shop.example", "garden.example", ""])];
    await tab.field(field).fill(value);
    await choose.one([() => tab.goes("Accounts"), () => tab.press("Back"), () => tab.page.goBack({ timeout: 1000 }), () => tab.field(field).blur(), () => tab.press("Lock")])();
    await comesIn(tab);
    await tab.goes("Aliases");
    await tab.page.locator("li.row button.what").filter({ hasText: alias }).click();
    if ((await tab.field(field).inputValue()) === value) shown.push({ tab, alias, set: { [name]: value } });
  },
  async "archives an alias"(tab, choose) {
    await comesIn(tab);
    await tab.goes("Aliases");
    const all = tab.button(/^More for /);
    await all.nth(choose.upTo(Math.min(8, await all.count()))).click();
    await tab.pick("Archive");
    const asks = tab.page.getByRole("dialog");
    if (await asks.isVisible()) await asks.getByRole("button", { name: choose.may(0.8) ? "Archive" : "Cancel", exact: true }).click();
  },
  async "switches an alias off or on"(tab, choose) {
    await DEEDS["opens an alias"](tab, choose);
    await tab.press("More");
    await tab.page.getByRole("menuitem", { name: /activate$/ }).click();
    const asks = tab.page.getByRole("dialog");
    if (await asks.isVisible()) await asks.getByRole("button", { name: choose.may(0.8) ? "Deactivate" : "Cancel", exact: true }).click();
  },
  async "signs in to a Duck account again"(tab) {
    await comesIn(tab);
    await tab.signsIn(tab.name);
  },
  async "looks away and back"(tab) {
    await comesIn(tab);
    await tab.looksAway();
  },
  async "searches"(tab, choose) {
    await comesIn(tab);
    await tab.goes("Aliases");
    await tab.page.getByRole("searchbox").fill(choose.one(["shop", "EXAMPLE", "duck", "none of them"]));
  },
};

test("random use", (t) => path(t, eider(), async (w) => {
  w.judge.isRandom = true;
  w.judge.mayFail = true;
  w.judge.expect("ERROR", "WARN");
  const tabs = [];
  for (const name of ["ann", "joe"]) {
    const laptop = await (await w.person(name)).joins();
    await laptop.signsIn(name);
    await laptop.makes("shop.example");
    const phone = await w.person(name, { viewport: { width: 390, height: 760 } });
    tabs.push(laptop, await laptop.tab(), phone);
  }
  for (const tab of tabs) await tab.unlocks();
  const now = async (act, undo, choose) => (await act(), await delay(choose.upTo(3000)), await undo());
  const incidents = [
    ...INCIDENTS(w, { loses: /^POST / }),
    { name: "a device has no network", happen: (choose) => ((context) => now(() => context.setOffline(true), () => context.setOffline(false), choose))(choose.one(tabs).page.context()) },
    { name: "nobody touches the prompt", happen: (choose) => ((manager) => now(() => (manager.answers = "no"), () => (manager.answers = "yes"), choose))(choose.one(tabs).manager) },
    { name: "DuckDuckGo is out of order", happen: async (choose) => w.duck.fails(/ /, choose.one([500, 429, "nothing", "words"])) },
  ];
  await wander(w, { tabs, words, deeds: DEEDS, home: comesIn, incidents });

  // somebody may have typed anything as access token, or put their account away: they put that right
  for (const tab of [tabs[0], tabs[3]]) {
    await comesIn(tab);
    await tab.goes("Accounts");
    await tab.field("Duck address").fill(tab.name);
    await insists(tab, "Sign in", tab.field("One-time passphrase"));
    await tab.field("One-time passphrase").fill(w.duck.accounts.get(tab.name).passphrase);
    await insists(tab, "Sign in", tab.field("Duck address"));
    await tab.saved();
    if (tab.vault.accounts.find((a) => a.username === tab.name).archived) {
      await tab.press(/^Archived/);
      await tab.choose(`${tab.name}@duck.com`, "Unarchive");
      await tab.saved();
    }
  }
  // no page is opened anew: each still does what it is for, sends what it has, and hears of the others
  for (const tab of tabs) {
    await comesIn(tab);
    await tab.looksAway();
    await tab.saved();
    await tab.goes("Create");
    if (await tab.button("Create another").isVisible()) await tab.press("Create another");
    await tab.field("Site").fill("last.example");
    const from = tab.page.getByLabel("Duck account");
    if (await from.isVisible()) await from.selectOption({ label: `${tab.name}@duck.com` });
    await insists(tab, "Create", tab.button("Create another"));
    await tab.saved();
  }
  for (const tab of tabs) {
    await tab.looksAway();
    await tab.agrees();
  }
  for (const { tab, alias, set } of shown) {
    const [[name, value]] = Object.entries(set), saved = w.judge.users.get(tab.vault.id).rows.filter(({ patch }) => patch.alias === alias).map(({ patch }) => patch.set);
    assert.ok(saved.some((set) => set[name] === value), `${tab.name} was shown ${name} ${value.slice(0, 40)} of ${alias}, and saved were ${JSON.stringify(saved).slice(0, 2000)}`);
  }
  // after Lock, browser keeps nothing that can be read
  for (const tab of tabs) {
    if (await tab.page.locator("nav").isVisible()) await tab.locks();
    const kept = await tab.kept();
    for (const { address, label } of tab.vault.aliases) assert.ok(!kept.includes(address) && !(label && kept.includes(label)), `${tab.name}'s browser keeps ${address}`);
  }
}, 30));
