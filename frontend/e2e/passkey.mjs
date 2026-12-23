import { chromium } from "playwright-core";

// Drives a running server with Chrome's virtual PRF authenticator.
// EIDER_URL=http://localhost:8080 EIDER_INVITE=$(eider invite) npm run e2e
const BASE = process.env.EIDER_URL ?? "http://localhost:8080";
const invite = process.env.EIDER_INVITE;
if (!invite) throw new Error("EIDER_INVITE is required");

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const context = await browser.newContext();
const page = await context.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
const cdp = await context.newCDPSession(page);
await cdp.send("WebAuthn.enable");
const authenticator = (opts = {}) =>
    cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
            protocol: "ctap2",
            ctap2Version: "ctap2_1",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            hasPrf: true,
            automaticPresenceSimulation: true,
            ...opts,
        },
    });
const first = await authenticator();
const step = (s) => console.log("✓", s);
const tab = (name, p = page) => p.locator("nav").getByRole("button", { name, exact: true });
const field = (name, p = page) => p.locator("main").getByLabel(name, { exact: true });
const press = (name, p = page) => p.locator("main").getByRole("button", { name, exact: true }).click();
const back = () => page.getByRole("button", { name: "Back" }).click();
// Saves sync in the background; the header shows a spinner or "Not saved" until they land.
const synced = (p = page) => p.waitForFunction(() => !document.querySelector('header [aria-label="Saving"]') && !/Not saved/.test(document.querySelector("header").textContent));
// The vault is open: the accounts tab lists this account.
const listed = (p = page) => p.getByRole("button", { name: /^alice@duck\.com \d/ });
const reopened = async (p = page) => {
    await tab("Accounts", p).click({ timeout: 15000 });
    await listed(p).waitFor();
};
const choose = async (of, action) => {
    await press(`More for ${of}`);
    await page.getByRole("menuitem", { name: action, exact: true }).click();
};
// Archiving asks first (answer "ask"), until "Do not ask again" is ticked (answer "stop"). Undoing never asks.
const dialog = () => page.getByRole("dialog");
const archived = () => page.locator("main").getByRole("button", { name: /^Archived/ });
const archive = async (answer) => {
    await choose("alice@duck.com", "Archive");
    if (answer === "stop") await dialog().getByLabel("Do not ask again").check();
    if (answer) await dialog().getByRole("button", { name: "Archive", exact: true }).click();
    await archived().waitFor();
    await synced();
};
const unarchive = async () => {
    await archived().click();
    await choose("alice@duck.com", "Unarchive");
    await back();
    await listed().waitFor();
    await synced();
};
const signIn = async (token) => {
    await field("Duck address").fill("alice@duck.com");
    await press("Use access token");
    await field("Access token").fill(token);
    await press("Sign in");
};
// How many rows the server holds for this user (one page holds them all here).
const rows = () => page.evaluate(async () => (await (await fetch("/api/v1/items")).json()).items.length);

// What this browser stores: every database name, and how many accounts the vault's fold holds.
const stored = () =>
    page.evaluate(async () => {
        const names = (await indexedDB.databases()).map((d) => d.name);
        const name = names.find((n) => n.startsWith("eider-vault-"));
        if (!name) return { names, accounts: 0 };
        const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        const accounts = await new Promise((resolve) => {
            const req = db.transaction("accounts").objectStore("accounts").count();
            req.onsuccess = () => resolve(req.result);
        });
        db.close();
        return { names, accounts };
    });
// A database in an older layout, which opening the vault must delete.
const OLD = "eider-00000000-0000-4000-8000-000000000000";

await page.goto(BASE);
await page.evaluate((name) => new Promise((resolve) => (indexedDB.open(name).onsuccess = (e) => (e.target.result.close(), resolve()))), OLD);
await press("New vault");
await field("Invite").fill(invite);
await press("Create vault");
await page.getByText("No Duck account yet").waitFor({ timeout: 15000 });
step("registered and unlocked with empty vault");

await press("Sign in to one");
await signIn("tok-123");
await field("Site").waitFor();
await synced();
// Chrome's URL parser accepts "my bank" as a host; the site check must still refuse it.
await field("Site").fill("my bank");
await press("Create");
await page.getByText("Enter a web address, like github.com.").waitFor();
await field("Site").fill("");
await reopened();
step("account saved and synced; a site Chrome would accept as a host is still refused");
const device = await stored();
if (device.accounts !== 1) throw new Error(`expected the device to keep one account, found ${device.accounts}`);
if (device.names.includes(OLD)) throw new Error("an older Eider database was left on the device");
step("the device keeps the fold, one record per item, and no older database");

await page.getByRole("button", { name: "Lock" }).click();
await page.waitForTimeout(1500);
if (await page.locator("nav").count()) throw new Error("Lock was followed by an automatic unlock");
if ((await stored()).accounts !== 0) throw new Error("Lock left the vault on the device");
await press("Unlock");
await reopened();
step("lock waits for a tap; unlocked again, account decrypted from server");

// "Stay unlocked" (on by default) reopens the vault on reload without a passkey; turned off, the
// passkey prompt opens on load instead, and no tab keeps the vault on the device.
let logins = 0;
page.on("requestfinished", (r) => r.url().endsWith("/api/v1/login/finish") && logins++);
await page.reload();
await reopened();
if (logins !== 0) throw new Error("a reload asked for a passkey with Stay unlocked on");
step("reload keeps the vault unlocked without a passkey");
const other = await context.newPage();
await other.goto(BASE);
await reopened(other);
await tab("Settings").click();
await page.getByRole("switch", { name: "Stay unlocked" }).click();
if ((await stored()).accounts !== 0) throw new Error("turning Stay unlocked off left the vault on the device");
// The other tab saves and syncs after the switch went off; it must not store the vault again.
const pulled = other.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/items" && r.request().method() === "GET");
await listed(other).click();
await field("Notes", other).fill("laptop");
await field("Notes", other).blur();
await pulled;
await other.waitForTimeout(500); // the fold of that page commits right after the response
await other.close();
if ((await stored()).accounts !== 0) throw new Error("another tab stored the vault after Stay unlocked went off");
await page.reload();
await reopened();
if (logins !== 1) throw new Error(`with Stay unlocked off, expected one passkey sign-in on reload, saw ${logins}`);
if ((await stored()).accounts !== 0) throw new Error("with Stay unlocked off, the vault was stored on the device");
await tab("Settings").click();
await page.getByRole("switch", { name: "Stay unlocked" }).click();
await tab("Accounts").click();
step("with Stay unlocked off, a reload opens the passkey prompt, syncs, and no tab stores the vault");

// An edit appends a newer row for the same item; after a reload the newest row must win.
await archive("ask");
await unarchive();
await page.reload();
await reopened();
if (await archived().count()) throw new Error("newest edit lost after reload: still archived");
step("edits append rows and the newest wins after reload");
await archive("stop");

// Signing in to a known account refreshes its token in place: one account, notes and archive flag kept.
await signIn("tok-456");
await field("Duck address").waitFor();
await synced();
if (await listed().count()) throw new Error("signing in again lost the archive flag");
await archived().click();
if ((await listed().count()) !== 1) throw new Error("signing in again duplicated the account");
await back();
step("signing in to a known account updates it in place");
await unarchive();
await archive();
if (await dialog().count()) throw new Error("archiving asked again after Do not ask again");
step("archiving asks first, until told not to");

// An edit the server never received waits in the outbox: the header says so, and the next open sends it once.
const before = await rows();
await page.route("**/api/v1/items", (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
await archived().click();
await choose("alice@duck.com", "Unarchive");
await page.getByRole("button", { name: "Not saved" }).waitFor({ timeout: 15000 });
await page.unrouteAll();
await page.reload();
await reopened();
await synced();
if ((await rows()) !== before + 1) throw new Error(`expected the outbox to send one row, the server went from ${before} to ${await rows()}`);
step("an unsent edit waits in the outbox and goes out once on the next open");

// DuckDuckGo is not here to answer, so its part of the relay is played by the test.
await page.route("**/api/v1/ddg/generate", (r) => r.fulfill({ json: { address: "quiet-lake-heron" } }));
await page.route("**/api/v1/ddg/status", (r) => r.fulfill({ json: { active: false } }));
await tab("Create").click();
await field("Site").fill("https://shop.example/cart");
await press("Create");
await page.getByRole("heading", { name: "quiet-lake-heron@duck.com" }).waitFor();
await press("Create another");
await field("Site").waitFor();
await synced();
step("a new alias shows its address, and its site is cut from a pasted link");

// A list looks as it did when the user comes back from one of its aliases.
const row = page.getByRole("button", { name: "shop.example quiet-lake-heron@duck.com" });
await tab("Aliases").click();
await page.getByRole("searchbox").fill("lake");
await row.click();
await field("Notes").fill("Winter order");
await field("Notes").blur();
await synced();
await page.goBack();
if ((await page.getByRole("searchbox").inputValue()) !== "lake") throw new Error("going back lost the search");
await page.goForward();
if ((await field("Notes").inputValue()) !== "Winter order") throw new Error("going forward lost the alias");
const trail = await page.evaluate(() => [location.href, JSON.stringify(history.state)].join());
if (/lake|shop/.test(trail)) throw new Error(`the browser's history names an alias: ${trail}`);
step("back and forward move between screens, and history names no alias");

await press("Write");
await field("Recipient").fill("jane@example.com");
const mail = await page.locator("main").getByRole("link", { name: "Write" }).getAttribute("href");
if (mail !== "mailto:jane_at_example.com_quiet-lake-heron@duck.com") throw new Error(`mail goes to ${mail}`);
await press("More");
await page.getByRole("menuitem", { name: "Deactivate" }).click();
await dialog().getByRole("button", { name: "Cancel" }).click();
if (await page.getByText("Inactive").count()) throw new Error("Cancel deactivated the alias");
await press("More");
await page.getByRole("menuitem", { name: "Deactivate" }).click();
await dialog().waitFor();
await page.keyboard.press("Enter"); // The answer the question is about has the focus.
await page.getByText("Inactive").waitFor();
await synced();
await page.unrouteAll();
step("writing goes through DuckDuckGo's address, and deactivating always asks");

// The session is still fresh from sign-in, so answer the first passkey change with reauth,
// as the server would after two minutes, to drive the confirmation path (a sign-in bound to this user).
let confirms = 0;
page.on("requestfinished", (r) => r.url().endsWith("/api/v1/login/finish") && r.postData()?.includes('"user_id"') && confirms++);
const reauthOnce = (pattern) =>
    page.route(pattern, (route) => route.fulfill({ status: 401, json: { error: "reauth" } }), { times: 1 });

// An idle virtual key with no credential would answer the confirmation prompt and abort it,
// so the second key starts responding only once the first has confirmed.
const second = await authenticator({ transport: "usb", automaticPresenceSimulation: false });
await reauthOnce("**/api/v1/register/start");
await page.route("**/api/v1/login/finish", async (route) => {
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: true });
    await route.continue();
});

await tab("Settings").click();
const passkeys = page.getByRole("button", { name: /^More for .* passkey$/ });
await press("Add passkey");
await passkeys.nth(1).waitFor({ timeout: 15000 });
if (confirms !== 1) throw new Error(`expected one confirmation, saw ${confirms}`);
step("second passkey added after confirming with the first");
await page.unrouteAll();

// A label changes nothing about access, so renaming needs no confirmation.
await passkeys.first().click();
await page.getByRole("menuitem", { name: "Rename" }).click();
await page.getByLabel(/^Name of passkey/).fill("  Laptop ");
await page.keyboard.press("Enter");
await page.getByRole("button", { name: "More for Laptop" }).waitFor({ timeout: 15000 });
if (confirms !== 1) throw new Error("renaming a passkey asked for confirmation");
step("passkey renamed with the ordinary session");

const [download] = await Promise.all([page.waitForEvent("download"), press("Export aliases")]);
if (!/^eider-aliases-\d{4}-\d{2}-\d{2}\.csv$/.test(download.suggestedFilename())) throw new Error(`export name: ${download.suggestedFilename()}`);
const chunks = [];
for await (const chunk of await download.createReadStream()) chunks.push(chunk);
const csv = Buffer.concat(chunks).toString("utf8");
if (!/^\uFEFFaddress,account,label,notes,created,status,archived\r\nquiet-lake-heron@duck\.com,alice@duck\.com,shop\.example,Winter order,[^,]+,Inactive,no\r\n$/.test(csv)) throw new Error(`export content: ${JSON.stringify(csv)}`);
step("aliases export as a CSV file");

await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: first.authenticatorId });
await page.getByRole("button", { name: "Lock" }).click();
await press("Unlock");
await reopened();
step("second passkey unlocks the same vault");

// Giving up on a confirmation must leave the session and the unlocked vault as they were. A key with
// no credential for this site answers the prompt at once and ends it, as a cancel does.
await reauthOnce("**/api/v1/credentials/*/revoke");
await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: false });
const stranger = await authenticator();
await tab("Settings").click();
await choose("Laptop", "Remove");
await dialog().getByRole("button", { name: "Remove" }).click();
await page.getByRole("alert").waitFor({ timeout: 15000 });
if (confirms !== 1) throw new Error("a cancelled confirmation must not complete");
const status = await page.evaluate(async () => (await fetch("/api/v1/credentials")).status);
if (status !== 200) throw new Error(`session lost after cancelling: ${status}`);
await reopened();
await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: stranger.authenticatorId });
await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: true });
step("cancelled confirmation keeps the session and the unlocked vault");

await reauthOnce("**/api/v1/credentials/*/revoke");
await tab("Settings").click();
await choose("Laptop", "Remove");
await dialog().getByRole("button", { name: "Remove" }).click();
await page.getByText(/^Removed /).waitFor({ timeout: 15000 });
await page.getByText("This is your only passkey").waitFor();
await passkeys.click();
if (await page.getByRole("menuitem", { name: "Remove" }).count()) throw new Error("the last passkey can still be removed");
await page.unrouteAll();
if (confirms !== 2) throw new Error(`expected two confirmations, saw ${confirms}`);
step("first passkey removed after confirming with the second");

await browser.close();
console.log("E2E OK");
