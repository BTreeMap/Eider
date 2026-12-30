// What whoever runs Eider does from the command line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { ENGINE, path } from "./world.mjs";

test("the command line", (t) => path(t, eider(), async (w) => {
  const today = () => new Date().toISOString().slice(0, 10), began = today();
  assert.match(await w.run("--version"), /^eider \d+\.\d+\.\d+/);
  for (const hours of ["0", "8761", "-1", "x"]) await assert.rejects(w.run("invite", `--hours=${hours}`));
  // more people can come with one invite, until it ends
  const ann = await (await w.person("ann")).joins(), [invite] = w.judge.invites.keys();
  const joe = await w.person("joe");
  await joe.open();
  await joe.press("New vault");
  await joe.field("Invite").fill(invite);
  await joe.press("Create vault");
  await joe.isIn();
  await ann.signsIn("ann");
  await ann.makes("shop.example");
  await ann.goes("Settings");
  await ann.button(/^More for /).click();
  await ann.pick("Rename");
  await ann.page.keyboard.type("of \u001b[31mAnn");
  await ann.page.keyboard.press("Enter");
  await ann.saved();

  const [annes, joes] = w.judge.users.keys();
  const rows = (await w.run("users", "list")).trimEnd().split("\n").map((line) => line.split(/\s{2,}/));
  assert.deepEqual(rows[0], ["USER", "CREATED", "ITEMS", "SIZE", "PASSKEYS"]);
  // What a user calls a passkey does nothing to a terminal. Firefox lets nobody type such a thing.
  const [typed, given] = [ENGINE === "firefox" ? "of [31mAnn" : "of \ufffd[31mAnn", ENGINE === "webkit" ? "iOS passkey" : "Linux passkey"];
  assert.deepEqual(rows.slice(1).map(([user, , ...more]) => [user, ...more]), [[annes, "2", "568 bytes", typed], [joes, "0", "0 bytes", given]]);
  for (const [, day] of rows.slice(1)) assert.ok(day === began || day === today(), day);

  // user who is deleted is out at once, with all that they had
  w.judge.expect("401 ");
  await assert.rejects(w.run("users", "delete", "00000000-0000-4000-8000-000000000000"), /No user 00000000/);
  assert.equal(await w.run("users", "delete", annes), `Deleted user ${annes}: 1 passkeys, 2 items.\n`);
  w.judge.deletes(annes);
  await ann.goes("Create");
  await ann.press("Create");
  await ann.isOut();
  await ann.sees("Your session has ended");
  await ann.press("Unlock");
  await ann.sees("Unknown passkey");
  await joe.signsIn("joe");
  assert.equal((await w.run("users", "list")).split("\n").length, 3);
  // needs database alone, and says what is missing
  const { DATABASE_URL, ...rest } = w.env;
  w.env = rest;
  await assert.rejects(w.run("users", "list"), /DATABASE_URL must be set/);
  w.env = { DATABASE_URL };
  assert.match(await w.run("users", "list"), new RegExp(joes));
  await assert.rejects(w.run("invite"), /EIDER_SERVER_SECRET must be set/);
  w.env = { DATABASE_URL, ...rest };
}));
