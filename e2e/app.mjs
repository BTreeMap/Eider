// What `world.mjs` needs to know of Eider, and what a person does on its page.
//
//   EIDER   server binary (default target/release/eider)
//
// Needs openssl.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Duck } from "./duck.mjs";
import { Judge } from "./judge.mjs";
import { Passkeys } from "./passkeys.mjs";
import { Person } from "./person.mjs";
import { until } from "./world.mjs";

/** `behindAccess`: an access proxy such as Cloudflare's stands in front. `env`: other settings. `database`: file that fills it
 * before server runs. `managers`: password managers of people in it, by name. */
export const eider = ({ behindAccess = false, env = {}, database, managers = {} } = {}) => ({
  database,
  binary: resolve(process.env.EIDER ?? "target/release/eider"),
  ready: { api: /addr=\S+:(\d+)/ },
  isBehindAccess: () => behindAccess,
  judge: (w) => Object.assign(new Judge(w), { managers: new Set(Object.values(managers)) }),
  person: async (w, page, name) => {
    const manager = (managers[name] ??= new Passkeys());
    w.judge.managers.add(manager);
    await manager.install(page.context());
    return new EiderPerson(w, page, name, manager);
  },
  async env(w) {
    w.duck = new Duck(w.note);
    mkdirSync(w.file("duck"));
    await w.duck.start(w.file("duck"));
    for (const name of ["ann", "ann_work", "joe"]) w.duck.knows(name);
    w.provider.knows("ann");
    /** From command line, as whoever runs the server does. */
    w.invites = async (hours = 24) => {
      const invite = (await w.run("invite", "--hours", String(hours))).trim();
      w.judge.invites.set(invite, Date.now() + hours * 3_600_000);
      return invite;
    };
    return { EIDER_LISTEN_ADDR: "127.0.0.1:0", EIDER_SERVER_SECRET: "a secret for tests only, 32 characters or more", EIDER_RP_ID: "localhost", EIDER_ORIGIN: w.origin, ...w.duck.env, ...env };
  },
  stop: (w) => w.duck.stop(),
});

/** For tests that are same in every app. */
export const app = eider;

/** Page of same origin where Eider does not run. */
export const BLANK = "/favicon.svg";

/** One tab of somebody. */
class EiderPerson extends Person {
  constructor(w, page, name, manager) {
    super(w, page, name);
    this.manager = manager;
    page.on("framenavigated", (frame) => frame === page.mainFrame() && frame.url().startsWith(w.origin) && ![`${w.origin}/`, `${w.origin}${BLANK}`].includes(frame.url()) && w.judge.odd.push(`address names something: ${frame.url()}`));
  }

  /** Second tab of same browser. */
  tab = async () => new EiderPerson(this.w, await this.page.context().newPage(), this.name, this.manager);

  /** Their vault, as judge knows it. */
  get vault() {
    const id = this.manager.all.at(-1).user.toString("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
    return this.w.judge.vault(id);
  }

  /** Tabs have names of their own. */
  press = (name) => this.button(name).and(this.page.locator(":not(nav *)")).click();
  goes = (place) => this.button(place, this.page.locator("nav")).click();
  isIn = () => this.page.locator("nav").waitFor();
  isOut = () => this.button(/^(Unlock|Create vault)$/).first().waitFor();

  /** New vault of their own. */
  async joins() {
    const invite = await this.w.invites();
    await this.open();
    await this.press("New vault");
    await this.field("Invite").fill(invite);
    await this.press("Create vault");
    await this.isIn();
    return this;
  }

  /** On this device, with passkey that they have already. */
  async unlocks() {
    await this.open();
    if (!(await this.page.locator("nav").isVisible())) await this.press("Unlock");
    await this.isIn();
    return this;
  }

  async locks() {
    await this.press("Lock");
    await this.isOut();
  }

  /** Page is "hidden" behind others from now on, or "visible" again. */
  becomes = (state) =>
    this.page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
      Object.defineProperty(document, "hidden", { value: state === "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  /** At another app, and back. */
  async looksAway() {
    await this.becomes("hidden");
    await this.becomes("visible");
  }

  /** Server comes to have all that was changed here, and nobody has to do anything for it: what page holds back, it says. */
  async saved() {
    await this.rests();
    await this.page.getByRole("img", { name: "Saving" }).waitFor({ state: "detached" });
    await this.button(/^Not (saved|synced)$/).waitFor({ state: "detached" });
    await this.w.judge.rest();
  }

  /** Another device of theirs saves these, in any order. */
  async adds(patches) {
    await this.page.evaluate((rows) => Promise.all(rows.map(async (ciphertext) => {
      const { status } = await fetch("/api/v1/items", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ciphertext }) });
      if (status !== 204) throw new Error(`row refused: ${status}`);
    })), patches.map((patch) => this.w.judge.seals(this.vault.id, patch)));
    await this.w.judge.rest();
  }

  /** Vault comes to have this. */
  holds = (look, expected) => until(async () => (await this.w.judge.rest(), assert.deepEqual(look(this.vault), expected), true), "content of vault");

  /** To a Duck account, with passphrase that was mailed. */
  async signsIn(username) {
    await this.goes("Accounts");
    await this.signsInHere(username);
  }

  async signsInHere(username) {
    const account = this.w.duck.accounts.get(username);
    await this.field("Duck address").fill(username);
    await this.press("Sign in");
    await this.field("One-time passphrase").waitFor();
    await this.field("One-time passphrase").fill(account.passphrase);
    this.w.judge.hides(account.passphrase);
    await this.press("Sign in");
    await this.field("One-time passphrase").waitFor({ state: "detached" });
    await this.saved();
  }

  /** Alias for a site. Returns its address, from what page copies. */
  async makes(site) {
    await this.goes("Create");
    if (await this.button("Create another").isVisible()) await this.press("Create another");
    await this.field("Site").fill(site);
    await this.press("Create");
    await this.button("Create another").waitFor();
    return this.copies(() => this.button("Copy", this.page.locator(".made")).click());
  }

  /** One of lists of aliases, accounts or passkeys. */
  row = (name) => this.page.locator("li.row").filter({ has: this.page.locator(".what").getByText(name, { exact: true }) });

  async choose(name, item) {
    await this.button(/^More for /, this.row(name)).click();
    await this.pick(item);
  }

  /** [name, line under it], from top. */
  async rows() {
    await this.rests();
    return this.page.locator("li.row .what").evaluateAll((all) => all.map((row) => row.innerText.split("\n").map((line) => line.trim()).filter(Boolean)));
  }

  /** Page comes to list these, from top. */
  lists = (expected) => until(async () => assert.deepEqual(await this.rows(), expected) ?? true, "list");

  /** From list, or from anywhere. */
  async opens(name) {
    await this.goes("Aliases");
    await this.row(name).locator("button.what").click();
    await this.field("Notes").waitFor();
  }

  /** Every list shows what is in vault. */
  async agrees() {
    await this.saved();
    const { accounts, aliases } = this.vault;
    const line = ({ address, label, active }) => [label || address, ...(active ? (label ? [address] : []) : [active === null ? "Not on account" : "Inactive"])];
    const count = ({ username }) => aliases.filter((a) => a.account === username).length;
    const account = (a) => [`${a.username}@duck.com`, `${count(a)} ${count(a) === 1 ? "alias" : "aliases"}`];
    for (const [place, all, words] of [["Aliases", aliases, line], ["Accounts", accounts, account]]) {
      await this.goes(place);
      await this.lists(all.filter((one) => !one.archived).map(words).slice(0, 100));
      const archived = all.filter((one) => one.archived);
      assert.equal(await this.button(/^Archived/).count(), archived.length ? 1 : 0);
      if (!archived.length) continue;
      await this.button(/^Archived/).click();
      await this.lists(archived.map(words).slice(0, 100));
    }
  }

  /** All that this browser keeps, as text. Keys that it cannot hand out are named. */
  kept = () =>
    this.page.evaluate(async () => {
      const done = (ask) => new Promise((yes, no) => ((ask.onsuccess = () => yes(ask.result)), (ask.onerror = () => no(ask.error))));
      const all = { ...localStorage, ...sessionStorage, history: history.state, address: location.href };
      for (const { name } of await indexedDB.databases()) {
        const db = await done(indexedDB.open(name));
        for (const store of db.objectStoreNames) all[`${name.replace(/-v2-.*/, "")}/${store}`] = await done(db.transaction(store).objectStore(store).getAll());
        db.close();
      }
      return JSON.stringify(all, (_, value) => (value instanceof CryptoKey ? `${value.algorithm.name}, ${value.extractable ? "extractable" : "fixed"}` : value instanceof Set ? [...value] : value));
    });
}
