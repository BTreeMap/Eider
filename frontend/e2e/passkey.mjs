import { chromium } from "playwright-core";

// Drives a running server with Chrome's virtual PRF authenticator.
// EIDER_URL=http://localhost:8080 EIDER_INVITE=$(eider invite) npm run e2e
const BASE = process.env.EIDER_URL ?? "http://localhost:8080";
const invite = process.env.EIDER_INVITE;
if (!invite) throw new Error("EIDER_INVITE is required");

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const page = await browser.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
const cdp = await page.context().newCDPSession(page);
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
// Saves sync in the background; the header says "Saving" or "Not saved" until they land.
const synced = () => page.waitForFunction(() => !/Saving|Not saved/.test(document.querySelector("header")?.textContent ?? ""));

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
await page.getByRole("button", { name: "Use an invite" }).click();
await page.getByLabel("Invite").fill(invite);
await page.getByRole("button", { name: "Create with passkey" }).click();
await page.getByText("No Duck account yet").waitFor({ timeout: 15000 });
step("registered and unlocked with empty vault");

await page.getByRole("button", { name: "Sign in to a Duck account" }).click();
await page.getByLabel("Duck address").fill("alice@duck.com");
await page.getByRole("button", { name: "Use an access token" }).click();
await page.getByLabel("Access token").fill("tok-123");
await page.getByRole("button", { name: "Sign in", exact: true }).click();
await page.getByLabel("Site", { exact: true }).waitFor();
await synced();
// Chrome's URL parser accepts "my bank" as a host; the site check must still refuse it.
await page.getByLabel("Site", { exact: true }).fill("my bank");
await page.locator("main").getByRole("button", { name: "New alias" }).click();
await page.getByText("Use a web address, like github.com.").waitFor();
await page.getByLabel("Site", { exact: true }).fill("");
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("account saved and synced");
const device = await stored();
if (device.accounts !== 1) throw new Error(`expected the device to keep one account, found ${device.accounts}`);
if (device.names.includes(OLD)) throw new Error("an older Eider database was left on the device");
step("the device keeps the fold, one record per item, and no older database");

await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Lock" }).click();
await page.waitForTimeout(1500);
if (await page.locator("nav").count()) throw new Error("Lock was followed by an automatic unlock");
if ((await stored()).accounts !== 0) throw new Error("Lock left the vault on the device");
await page.getByRole("button", { name: "Unlock with passkey" }).click();
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("lock waits for a tap; unlocked again, account decrypted from server");

// "Stay unlocked" (on by default) reopens the vault on reload without a passkey; turned off, the
// passkey prompt opens on load instead.
let logins = 0;
page.on("requestfinished", (r) => r.url().endsWith("/api/v1/login/finish") && logins++);
const reopened = async () => {
    await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click({ timeout: 15000 });
    await page.getByText("alice@duck.com").waitFor();
};
await page.reload();
await reopened();
if (logins !== 0) throw new Error("a reload asked for a passkey with Stay unlocked on");
step("reload keeps the vault unlocked without a passkey");
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("switch", { name: "Stay unlocked" }).click();
if ((await stored()).accounts !== 0) throw new Error("turning Stay unlocked off left the vault on the device");
await page.reload();
await reopened();
if (logins !== 1) throw new Error(`with Stay unlocked off, expected one passkey sign-in on reload, saw ${logins}`);
if ((await stored()).accounts !== 0) throw new Error("with Stay unlocked off, the vault was stored on the device");
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("switch", { name: "Stay unlocked" }).click();
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click();
step("with Stay unlocked off, a reload opens the passkey prompt, syncs, and stores nothing");

// An edit appends a newer row for the same item; after a reload the newest row must win.
// Archiving asks first (answer "ask"), until "Don't ask again" is ticked (answer "stop").
const dialog = () => page.getByRole("dialog");
const toggle = async (from, to, answer) => {
    await page.locator("main").getByRole("button", { name: from, exact: true }).click();
    if (answer === "stop") await dialog().getByLabel("Don't ask again").check();
    if (answer) await dialog().getByRole("button", { name: from, exact: true }).click();
    await page.locator("main").getByRole("button", { name: to, exact: true }).waitFor();
    await synced();
};
await toggle("Archive", "Unarchive", "ask");
await toggle("Unarchive", "Archive");
await page.reload();
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click({ timeout: 15000 });
await page.getByText("alice@duck.com").waitFor();
if (await page.getByRole("button", { name: "Unarchive", exact: true }).count()) throw new Error("newest edit lost after reload: still archived");
step("edits append rows and the newest wins after reload");
await toggle("Archive", "Unarchive", "stop");

// Signing in to a known account refreshes its token in place: one account, label kept.
await page.getByRole("button", { name: "Sign in to a Duck account" }).click();
await page.getByLabel("Duck address").fill("alice@duck.com");
await page.getByRole("button", { name: "Use an access token" }).click();
await page.getByLabel("Access token").fill("tok-456");
await page.getByRole("button", { name: "Sign in", exact: true }).click();
await synced();
if ((await page.getByText("alice@duck.com").count()) !== 1) throw new Error("signing in again duplicated the account");
if (!(await page.getByRole("button", { name: "Unarchive", exact: true }).count())) throw new Error("signing in again lost the archive flag");
step("signing in to a known account updates it in place");
await toggle("Unarchive", "Archive");
await page.locator("main").getByRole("button", { name: "Archive", exact: true }).click();
await page.locator("main").getByRole("button", { name: "Unarchive", exact: true }).waitFor();
if (await dialog().count()) throw new Error("archiving asked again after Don't ask again");
await synced();
step("archiving asks first, until told not to");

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

await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Add a passkey" }).click();
await page.getByRole("button", { name: "Revoke" }).first().waitFor({ timeout: 15000 });
if (confirms !== 1) throw new Error(`expected one confirmation, saw ${confirms}`);
step("second passkey added after confirming with the first");
await page.unrouteAll();

// A label changes nothing about access, so renaming needs no confirmation.
const passkeyLabel = page.getByLabel(/^Name of passkey/).first();
await passkeyLabel.fill("  Laptop ");
await passkeyLabel.blur();
await page.getByLabel("Name of passkey Laptop").waitFor({ timeout: 15000 });
if (confirms !== 1) throw new Error("renaming a passkey asked for confirmation");
step("passkey renamed with the ordinary session");

const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download aliases" }).click()]);
if (!/^eider-aliases-\d{4}-\d{2}-\d{2}\.csv$/.test(download.suggestedFilename())) throw new Error(`export name: ${download.suggestedFilename()}`);
const chunks = [];
for await (const chunk of await download.createReadStream()) chunks.push(chunk);
const csv = Buffer.concat(chunks).toString("utf8");
if (csv !== "\uFEFFaddress,account,label,notes,created,status,archived\r\n") throw new Error(`export content: ${JSON.stringify(csv)}`);
step("aliases export as a CSV file");

await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: first.authenticatorId });
await page.getByRole("button", { name: "Lock" }).click();
await page.getByRole("button", { name: "Unlock with passkey" }).click();
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("second passkey unlocks the same vault");

// Giving up on a confirmation (here: never answering, so the prompt times out) must leave the
// session and the unlocked vault as they were.
await reauthOnce("**/api/v1/credentials/*/revoke");
await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: false });
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Revoke" }).first().click();
await dialog().getByRole("button", { name: "Revoke" }).click();
await page.getByRole("alert").waitFor({ timeout: 45000 });
if (confirms !== 1) throw new Error("a cancelled confirmation must not complete");
const status = await page.evaluate(async () => (await fetch("/api/v1/credentials")).status);
if (status !== 200) throw new Error(`session lost after cancelling: ${status}`);
await page.locator("nav").getByRole("button", { name: "Duck accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: true });
step("cancelled confirmation keeps the session and the unlocked vault");

await reauthOnce("**/api/v1/credentials/*/revoke");
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Revoke" }).first().click();
await dialog().getByRole("button", { name: "Revoke" }).click();
await page.getByText("revoked").waitFor({ timeout: 15000 });
if (await page.getByRole("button", { name: "Revoke" }).count()) throw new Error("last passkey still revocable");
await page.getByText("This is your only passkey").waitFor();
await page.unrouteAll();
if (confirms !== 2) throw new Error(`expected two confirmations, saw ${confirms}`);
step("first passkey revoked after confirming with the second");

await browser.close();
console.log("E2E OK");
