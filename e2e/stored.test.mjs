// What is stored stays readable: vault that an earlier release made, and database that comes back from a backup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { Passkeys } from "./passkeys.mjs";
import { path, until } from "./world.mjs";

/** Made by the release of 2026-12-28, with its own page. Test keys and made-up contents. */
const old = JSON.parse(readFileSync(new URL("old/vault.json", import.meta.url), "utf8"));
const app = (more) => eider({ database: "e2e/old/vault.sql", managers: { ann: Passkeys.from(old.keychain), phone: Passkeys.from(old.google) }, env: { EIDER_SERVER_SECRET: old.secret }, ...more });
const knows = ({ duck }) => {
  duck.accounts = new Map(old.duck.accounts);
  duck.addresses = new Map(old.duck.addresses);
};

test("a vault of an earlier release", (t) => path(t, app(), async (w) => {
  knows(w);
  const ann = await w.person("ann");
  // that page wrote name of last used account into browser
  await ann.open();
  const [id] = w.judge.users.keys(), key = `eider.account.${id}`;
  await ann.page.evaluate((key) => localStorage.setItem(key, "ann_work"), key);
  // and one before it had a database of another shape
  await ann.page.evaluate(() => new Promise((done) => (indexedDB.open("eider-00000000-0000-4000-8000-000000000000").onsuccess = (e) => (e.target.result.close(), done()))));
  await ann.unlocks();
  assert.deepEqual(ann.vault.aliases.map((a) => [a.label, a.notes, a.account, a.active, a.archived]), [
    ["old.example", "", "ann_work", true, true],
    ["b\u00fccher.example", "", "ann_work", true, false],
    ["", "", "ann", true, false],
    ["news.example", "", "ann", false, false],
    ["shop.example", "size 43\nblue \u2603 \"quoted\"", "ann", true, false],
  ]);
  await ann.agrees();
  assert.deepEqual(await ann.page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).sort()), ["eider", `eider-vault-v2-${id}`]);
  await ann.opens("shop.example");
  assert.equal(await ann.field("Notes").inputValue(), "size 43\nblue \u2603 \"quoted\"");
  // and goes on from there
  await ann.goes("Create");
  assert.equal(await ann.page.getByLabel("Duck account").inputValue(), "ann_work");
  assert.equal(await ann.page.evaluate((key) => localStorage.getItem(key), key), "#1");
  await ann.makes("tools.example");
  await ann.saved();
  const phone = await (await w.person("phone")).unlocks();
  await phone.agrees();
}));

test("a database that comes back from a backup", (t) => path(t, app(), async (w) => {
  knows(w);
  const laptop = await (await w.person("ann")).unlocks(), phone = await (await w.person("phone")).unlocks();
  const name = new URL(w.env.DATABASE_URL).pathname.slice(1);
  const stopped = async (work) => {
    await w.kill("SIGTERM");
    work();
    await w.boot();
  };
  const then = w.judge.remembers();
  await stopped(() => w.admin(`CREATE DATABASE ${name}_backup TEMPLATE ${name}`));
  try {
    // laptop reads on, phone does not
    await laptop.makes("lost.example");
    await laptop.opens("shop.example");
    await laptop.field("Notes").fill("lost, too");
    await laptop.goes("Aliases");
    await laptop.saved();
    // as docs/operations.md says
    const [, step] = readFileSync("docs/operations.md", "utf8").match(/psql -U eider eider -c "(.+)"\n/);
    await stopped(() => {
      w.admin(`DROP DATABASE ${name}`);
      w.admin(`CREATE DATABASE ${name} TEMPLATE ${name}_backup`);
      w.psql(step);
    });
  } finally {
    w.admin(`DROP DATABASE IF EXISTS ${name}_backup`);
  }
  w.judge.returns(then);
  w.judge.isReturned = true;
  w.judge.expect("400 GET /api/v1/items");
  const [[made]] = [...w.duck.addresses].slice(-1);
  w.duck.addresses.delete(made);
  // both come to show what server has, and what each of them adds from now on
  await phone.makes("phone.example");
  await phone.saved();
  await laptop.makes("laptop.example");
  await laptop.saved();
  await laptop.agrees();
  await phone.page.reload();
  await phone.isIn();
  await phone.agrees();
  assert.deepEqual(laptop.vault.aliases.slice(0, 3).map((a) => a.label), ["laptop.example", "phone.example", "old.example"]);
  assert.equal(laptop.vault.aliases.at(-1).notes, "size 43\nblue \u2603 \"quoted\"");
}));
