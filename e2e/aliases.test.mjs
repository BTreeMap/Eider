// What one person does with Eider, from an invite to a list that they take along.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buffer } from "node:stream/consumers";
import { eider } from "./app.mjs";
import { path, until } from "./world.mjs";

test("an alias for each site", (t) => path(t, eider(), async (w) => {
  const { duck } = w, ann = await (await w.person("ann")).joins();
  await ann.sees("No Duck accounts yet");
  await ann.press("Add account");
  await ann.signsInHere("ann");
  // and on where she came from
  // pasted link becomes its domain as soon as field is left
  await ann.field("Site").fill("https://shop.example/cart?item=1");
  await ann.field("Site").press("Tab");
  assert.equal(await ann.field("Site").inputValue(), "shop.example");
  const shop = await ann.makes("https://shop.example/cart?item=1");
  const [name] = [...duck.addresses.keys()];
  assert.equal(shop, `${name}@duck.com`);
  // newest first; one that is just made stands above, not in list
  await ann.lists([]);
  const news = await ann.makes("news.example");
  await ann.lists([["shop.example", shop]]);
  await ann.press("Create another");
  await ann.lists([["news.example", news], ["shop.example", shop]]);
  await ann.saved();
  await ann.agrees();

  // finds it again, by what it stands for or by its address
  await ann.goes("Aliases");
  const search = ann.page.getByRole("searchbox");
  for (const word of ["SHOP", shop.slice(3, 12)]) {
    await search.fill(word);
    await ann.lists([["shop.example", shop]]);
  }
  assert.equal(await ann.copies(() => ann.button(`Copy ${shop}`).click()), shop);
  await search.fill("nobody");
  await ann.sees("Nothing found");
  await search.fill("shop");

  // details: notes, and name of site
  await ann.row("shop.example").locator("button.what").click();
  await ann.page.getByRole("heading", { name: "shop.example", level: 1 }).waitFor();
  await ann.sees(/^ann@duck\.com, \w+/);
  await ann.field("Notes").fill("size 42\nblue \u2603");
  await ann.press("Back");
  assert.equal(await search.inputValue(), "shop");
  await search.fill("BLUE");
  await ann.lists([["shop.example", shop]]);
  await ann.opens("news.example");
  await ann.field("Site").fill("https://daily.example/today");
  await ann.field("Site").press("Enter");
  await ann.page.getByRole("heading", { name: "daily.example", level: 1 }).waitFor();
  assert.equal(await ann.field("Site").inputValue(), "daily.example");
  assert.equal(await ann.copies(() => ann.press("Copy")), news);
  await ann.saved();
  // same site in other words is no change
  const { length } = w.judge.users.get(ann.vault.id).rows;
  await ann.field("Site").fill(" https://daily.example/yesterday ");
  await ann.field("Site").press("Enter");
  assert.equal(await ann.field("Site").inputValue(), "daily.example");
  await ann.saved();
  assert.equal(w.judge.users.get(ann.vault.id).rows.length, length);
  // Escape takes back what was typed
  await ann.field("Site").fill("nonsense");
  await ann.field("Site").press("Escape");
  assert.equal(await ann.field("Site").inputValue(), "daily.example");

  // mail from an alias goes by DuckDuckGo
  await ann.press("Write");
  const write = ann.page.locator("main a").filter({ hasText: "Write" });
  assert.equal(await write.getAttribute("href"), null);
  await ann.field("Recipient").fill("Jane.Doe+x@example.com");
  assert.equal(await write.getAttribute("href"), `mailto:jane.doe%2Bx_at_example.com_${news.replace("@", "@")}`);
  await ann.sees(/Send from ann@example\.org/);

  // spam: off, and on again
  await ann.press("More");
  await ann.pick("Deactivate");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  assert.equal(duck.addresses.get(news.slice(0, -9)).active, true);
  await ann.press("More");
  await ann.pick("Deactivate");
  // answer that question is about has the focus
  await ann.page.getByRole("dialog").waitFor();
  await ann.page.keyboard.press("Enter");
  await until(() => duck.addresses.get(news.slice(0, -9)).active === false);
  await ann.sees(/, Inactive$/);
  await ann.saved();
  await ann.agrees();
  await ann.goes("Aliases");
  await ann.choose("daily.example", "Reactivate");
  await ann.lists([["daily.example", news], ["shop.example", shop]]);
  assert.equal(duck.addresses.get(news.slice(0, -9)).active, true);

  // out of sight, and found all the same
  await ann.choose("shop.example", "Archive");
  await ann.page.getByRole("dialog").getByLabel("Do not ask again").check();
  await ann.page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  await ann.lists([["daily.example", news]]);
  await ann.saved();
  await ann.agrees();
  await ann.goes("Aliases");
  await search.fill("shop");
  await ann.lists([["shop.example", shop]]);
  await ann.choose("shop.example", "Unarchive");
  await search.fill("");
  await ann.lists([["daily.example", news], ["shop.example", shop]]);
  await ann.choose("daily.example", "Archive");
  await ann.lists([["shop.example", shop]]);
  await ann.saved();
  await ann.goes("Create");
  await ann.lists([["shop.example", shop]]);
  await ann.goes("Aliases");
  await ann.choose("shop.example", "Write");
  await ann.field("Recipient").waitFor();

  // all of it as a file
  await ann.goes("Settings");
  const [file] = await Promise.all([ann.page.waitForEvent("download"), ann.press("Export aliases")]);
  assert.match(file.suggestedFilename(), /^eider-aliases-\d{4}-\d\d-\d\d\.csv$/);
  const lines = (await buffer(await file.createReadStream())).toString().replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME");
  assert.equal(lines, `\uFEFFaddress,account,label,notes,created,status,archived\r\n${news},ann@duck.com,daily.example,,TIME,Active,yes\r\n${shop},ann@duck.com,shop.example,"size 42\nblue \u2603",TIME,Active,no\r\n`);

  await ann.locks();
  await ann.press("Unlock");
  await ann.isIn();
  await ann.agrees();
}));

test("somebody who goes on while it signs in", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins();
  await ann.press("Add account");
  await ann.field("Duck address").fill("ann");
  await ann.press("Sign in");
  await ann.field("One-time passphrase").waitFor();
  await ann.field("One-time passphrase").fill(w.duck.accounts.get("ann").passphrase);
  w.lag = 1000;
  const told = ann.page.waitForResponse(/\/ddg\/login$/);
  await ann.press("Sign in");
  await ann.goes("Settings");
  w.lag = 0;
  await told;
  await ann.saved();
  assert.equal(await ann.page.locator("nav [aria-current]").innerText(), "Settings");
  await ann.agrees();
}));

test("two Duck accounts", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins();
  await ann.signsIn("ann");
  // with a token that she has from her browser's extension
  const { token } = w.duck.accounts.get("ann_work");
  w.judge.hides(token);
  await ann.field("Duck address").fill("ann_work@duck.com");
  await ann.press("Use access token");
  await ann.press("Cancel");
  assert.equal(await ann.field("Duck address").inputValue(), "ann_work");
  await ann.press("Use access token");
  await ann.page.getByLabel("Access token").fill(` ${token}\n`);
  await ann.press("Sign in");
  await ann.row("ann_work@duck.com").waitFor();
  assert.equal(await ann.field("Duck address").inputValue(), "");
  await ann.row("ann_work@duck.com").locator("button.what").click();
  await ann.field("Notes").waitFor();
  assert.equal(await ann.page.getByText("Inbox").count(), 0);
  await ann.goes("Create");
  await ann.page.getByLabel("Duck account").selectOption({ label: "ann_work@duck.com" });
  await ann.makes("office.example");
  await ann.holds((vault) => vault.aliases.map((a) => a.account), ["ann_work"]);
  // last one that was used is there next time, also after a reload
  await ann.page.reload();
  await ann.isIn();
  await ann.makes("tools.example");
  // or the one that is set
  await ann.goes("Settings");
  await ann.page.getByLabel("Default account").selectOption({ label: "ann@duck.com" });
  await ann.makes("shop.example");
  await ann.holds((vault) => vault.aliases.map((a) => a.account), ["ann", "ann_work", "ann_work"]);
  await ann.agrees();

  // notes on an account, and an account that is out of use: its aliases stay
  await ann.signsIn("ann_work");
  await ann.row("ann_work@duck.com").locator("button.what").click();
  await ann.sees("ann_work@example.org");
  await ann.field("Notes").fill("until June");
  await ann.press("More");
  await ann.pick("Archive");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  const accounts = (vault) => vault.accounts.map((a) => [a.username, a.label, a.archived]);
  await ann.holds(accounts, [["ann", "", false], ["ann_work", "until June", true]]);
  await ann.goes("Create");
  assert.equal(await ann.page.getByLabel("Duck account").count(), 0);
  await ann.agrees();
  // signed in again, it is same one
  await ann.signsIn("ann_work");
  await ann.holds(accounts, [["ann", "", false], ["ann_work", "until June", true]]);
  await ann.agrees();
  // with a token too: what Eider knew of it stays
  await ann.goes("Accounts");
  await ann.field("Duck address").fill("ann_work");
  await ann.press("Use access token");
  await ann.page.getByLabel("Access token").fill(token);
  await ann.press("Sign in");
  await ann.field("Duck address").waitFor();
  await ann.saved();
  assert.deepEqual(ann.vault.accounts.map((a) => [a.username, a.email]), [["ann", "ann@example.org"], ["ann_work", "ann_work@example.org"]]);
  // one that she had to use is used next time, though the first is back
  await ann.goes("Accounts");
  await ann.press(/^Archived/);
  await ann.choose("ann_work@duck.com", "Unarchive");
  await ann.goes("Settings");
  await ann.page.getByLabel("Default account").selectOption({ label: "Last used" });
  await ann.goes("Create");
  await ann.page.getByLabel("Duck account").selectOption({ label: "ann@duck.com" });
  await ann.goes("Accounts");
  await ann.choose("ann@duck.com", "Archive");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  await ann.makes("desk.example");
  await ann.goes("Accounts");
  await ann.press(/^Archived/);
  await ann.choose("ann@duck.com", "Unarchive");
  await ann.goes("Create");
  assert.equal(await ann.page.getByLabel("Duck account").inputValue(), "ann_work");
  await ann.goes("Accounts");
  await ann.choose("ann_work@duck.com", "Archive");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  // none is in use: nothing to create with, and way to them
  await ann.goes("Accounts");
  await ann.choose("ann@duck.com", "Archive");
  await ann.page.getByRole("dialog").getByRole("button", { name: "Archive" }).click();
  await ann.goes("Create");
  await ann.sees("All Duck accounts are archived");
  await ann.press("Show accounts");
  await ann.lists([["ann@duck.com", "1 alias"], ["ann_work@duck.com", "3 aliases"]]);
}));

test("what a person gets wrong", (t) => path(t, eider(), async (w) => {
  const { duck } = w, ann = await w.person("ann");
  const isWrong = async (...names) => assert.deepEqual(await ann.wrong(), names);
  // invite
  await ann.open();
  await ann.press("New vault");
  await ann.sees(/cannot be recovered/);
  assert.equal(await ann.button("Create vault").isDisabled(), true);
  w.judge.expect("401 POST /api/v1/register/start");
  await ann.field("Invite").fill("something");
  await ann.press("Create vault");
  await ann.sees("Invalid or expired");
  await isWrong("Invite");
  assert.equal(ann.manager.asked, 0);
  // as pasted from a terminal
  await ann.field("Invite").fill(` ${await w.invites()} `);
  await isWrong();
  await ann.press("Create vault");
  await ann.isIn();

  // name of a Duck account
  await ann.goes("Accounts");
  await ann.press("Sign in");
  for (const [typed, words] of [["a b", "Letters and numbers only"], ["nobody", "Refused by DuckDuckGo"]]) {
    w.judge.expect("502 POST /api/v1/ddg/loginlink");
    await ann.field("Duck address").fill(typed);
    await ann.press("Sign in");
    await ann.sees(words);
    await isWrong("Duck address");
  }
  await ann.field("Duck address").fill(" Ann@duck.com");
  assert.equal(await ann.page.getByText("Refused by DuckDuckGo").count(), 0);
  await ann.press("Sign in");
  await ann.sees("Check the inbox that ann@duck.com forwards to.");
  w.judge.expect("502 POST /api/v1/ddg/login");
  await ann.field("One-time passphrase").fill("wrong words here now");
  await ann.press("Sign in");
  await ann.sees("Invalid or expired");
  await isWrong("One-time passphrase");
  // as copied from a mail
  await ann.field("One-time passphrase").fill(`  ${duck.accounts.get("ann").passphrase.replace(" ", "\n ")} `);
  await ann.press("Sign in");
  await ann.row("ann@duck.com").waitFor();

  // site
  await ann.goes("Create");
  await ann.field("Site").fill("my bank");
  await ann.press("Create");
  await ann.sees("Not a web address");
  await isWrong("Site");
  // word on it goes as soon as somebody does something about it
  await ann.page.keyboard.press("End");
  await ann.field("Site").press("x");
  await isWrong();
  await ann.field("Site").fill(`${"a".repeat(260)}.example`);
  await ann.press("Create");
  await ann.sees(/too long/);
  assert.equal(duck.addresses.size, 0);
  // without a site it is an alias all the same; and twice the button is one alias
  await ann.field("Site").fill("");
  w.lag = 500;
  for (let i = 0; i < 2; i++) await ann.field("Site").press("Enter");
  w.lag = 0;
  await ann.press("Create another");
  assert.equal(duck.addresses.size, 1);
  await ann.saved();
  const [{ address }] = ann.vault.aliases;
  await ann.opens(address);
  // field of an alias says what is wrong, too, and keeps what was typed
  await ann.field("Site").fill("my bank");
  await ann.field("Site").press("Enter");
  await ann.sees("Not a web address");
  await isWrong("Site");
  assert.equal(await ann.field("Site").inputValue(), "my bank");
  await ann.field("Site").press("Escape");
  await isWrong();
  await ann.field("Notes").fill("x".repeat(4100));
  await ann.field("Notes").blur();
  await ann.sees(/too long/);
  await isWrong("Notes");
  assert.equal((await ann.field("Notes").inputValue()).length, 4100);
  await ann.field("Notes").press("Backspace");
  await isWrong();
  await ann.field("Notes").fill("x".repeat(4096));
  await ann.goes("Aliases");
  await ann.holds((vault) => vault.aliases[0].notes.length, 4096);
  // names that are no web addresses, for who wants them
  await ann.goes("Settings");
  await ann.page.getByRole("switch", { name: "Limit sites to domains" }).click();
  await ann.makes("My bank");
  await ann.agrees();
}));

test("a long list", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins();
  await ann.signsIn("ann");
  // made on other devices of hers: DuckDuckGo gives them out more slowly
  const names = Array.from({ length: 290 }, (_, i) => `site-${i}`);
  for (const name of names) w.duck.addresses.set(name, { account: "ann", active: true });
  await ann.adds(names.map((name, i) => ({ alias: `${name}@duck.com`, set: { account: "ann", created: Date.now(), label: `${name}.example`, active: true, ...(i % 5 === 2 && { archived: true }) } })));
  await ann.goes("Aliases");
  await ann.looksAway();
  const all = ann.vault.aliases.filter((a) => !a.archived), shows = (aliases) => ann.lists(aliases.map((a) => [a.label, a.address]));
  await shows(all.slice(0, 100));
  await ann.press("Show more");
  await shows(all.slice(0, 200));
  await ann.press("Show more");
  await shows(all);
  assert.equal(await ann.button("Show more").count(), 0);
  // from its end to another long one: that starts at its top
  await ann.press(/^Archived/);
  await ann.page.getByRole("heading", { name: "Archived" }).waitFor();
  assert.equal(await ann.page.evaluate(() => scrollY), 0);
  await ann.press("Back");
  const last = all.at(-1).label;
  // place in list is still there after a look at one of them, by arrow of page and by Back of browser
  for (const back of [() => ann.press("Back"), () => ann.page.goBack()]) {
    await ann.row(last).locator("button.what").click();
    await ann.field("Notes").waitFor();
    assert.equal(await ann.page.evaluate(() => scrollY), 0);
    await back();
    await until(async () => (await ann.page.evaluate(() => scrollY)) > 1000, "place in list");
    await ann.row(last).waitFor();
  }
  // letters of a search are no steps, and it finds what is archived, too
  await ann.goes("Settings");
  await ann.goes("Aliases");
  await ann.page.getByRole("searchbox").pressSequentially("site-7", { delay: 20 });
  await shows([...all.filter((a) => a.label.startsWith("site-7")), ...ann.vault.aliases.filter((a) => a.archived && a.label.startsWith("site-7"))]);
  await ann.page.goBack();
  await ann.button("Export aliases").waitFor();
  await ann.page.goForward();
  assert.equal(await ann.page.getByRole("searchbox").inputValue(), "site-7");
  await ann.locks();
  await ann.press("Unlock");
  await ann.isIn();
  await ann.agrees();
}));
