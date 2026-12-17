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

await page.goto(BASE);
await page.getByRole("button", { name: "Use an invite" }).click();
await page.getByLabel("Invite").fill(invite);
await page.getByRole("button", { name: "Continue with passkey" }).click();
const code = (await page.locator("code").textContent({ timeout: 15000 })).trim();
step(`registered, recovery code ${code.slice(0, 9)}…`);
await page.getByRole("button", { name: "I saved it" }).click();
await page.getByText("Add a Duck account first").waitFor();
step("unlocked with empty vault");

await page.getByRole("button", { name: "Add account" }).click();
await page.getByLabel("Duck address").fill("alice@duck.com");
await page.getByRole("button", { name: "Use an access token" }).click();
await page.getByLabel("Access token").fill("tok-123");
await page.getByRole("button", { name: "Add account" }).click();
await page.getByText("alice@duck.com").waitFor();
await page.waitForFunction(() => !document.body.innerText.includes("waiting to sync"));
step("account saved and synced");

await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Lock" }).click();
await page.getByRole("button", { name: "Sign in with passkey" }).click();
await page.getByRole("button", { name: "Accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("signed in again; account decrypted from server");

await page.reload();
await page.getByRole("button", { name: "Sign in with passkey" }).click();
await page.getByRole("button", { name: "Accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("fresh page load signs in and syncs");

// An idle virtual key with no credential would answer the confirmation prompt and abort it,
// so the second key starts responding only once the first has confirmed.
const second = await authenticator({ transport: "usb", automaticPresenceSimulation: false });
await page.route("**/api/v1/confirm/finish", async (route) => {
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: second.authenticatorId, enabled: true });
    await route.continue();
});

await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Add a passkey" }).click();
await page.getByRole("button", { name: "Revoke" }).first().waitFor({ timeout: 15000 });
step("second passkey added after confirming with the first");
await page.unrouteAll();

await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: first.authenticatorId });
await page.getByRole("button", { name: "Lock" }).click();
await page.getByRole("button", { name: "Sign in with passkey" }).click();
await page.getByRole("button", { name: "Accounts" }).click();
await page.getByText("alice@duck.com").waitFor();
step("second passkey unlocks the same vault");

page.once("dialog", (d) => d.accept());
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Revoke" }).first().click();
await page.getByText("revoked").waitFor({ timeout: 15000 });
if (await page.getByRole("button", { name: "Revoke" }).count()) throw new Error("last passkey still revocable");
step("first passkey revoked after confirming with the second");

await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: second.authenticatorId });
await authenticator();
await page.getByRole("button", { name: "Settings" }).click();
await page.getByRole("button", { name: "Lock" }).click();
await page.getByRole("button", { name: "Lost your passkeys?" }).click();
await page.getByLabel("Recovery code").fill(code);
await page.getByRole("button", { name: "Continue with passkey" }).click();
await page.getByRole("button", { name: "Accounts" }).click();
await page.getByText("alice@duck.com").waitFor({ timeout: 15000 });
step("recovery code enrolled a new passkey and opened the vault");

await browser.close();
console.log("E2E OK");
