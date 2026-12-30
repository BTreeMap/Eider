// Same page with passkeys of Chrome itself, where other flows put a password manager in their place: what page asks for, and
// what it reads, must fit a real browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eider } from "./app.mjs";
import { ENGINE, path, until } from "./world.mjs";

/** Its virtual authenticators, and for judge the key that each of them gave to page. */
class Chrome {
  /** { id, user, secret } */
  all = [];
  output = (secret) => secret;

  async install(context) {
    await context.exposeBinding("tellJudge", (_, id, user, key) => {
      let mine = this.all.find((one) => one.id.toString("base64url") === id);
      if (!mine) this.all.push((mine = { id: Buffer.from(id, "base64url"), user: Buffer.from(user, "base64") }));
      if (key) mine.secret = Buffer.from(key, "base64");
    });
    await context.addInitScript(() => {
      const text = (bytes) => bytes && btoa(String.fromCharCode(...new Uint8Array(bytes)));
      for (const what of ["create", "get"]) {
        const ask = navigator.credentials[what].bind(navigator.credentials);
        navigator.credentials[what] = async (options) => {
          const made = await ask(options);
          await window.tellJudge(made.id, text(options.publicKey.user?.id ?? made.response.userHandle), text(made.getClientExtensionResults().prf?.results?.first));
          return made;
        };
      }
    });
  }

  /** ... of `page`: laptop's own, or a key that is plugged in. */
  async plugIn(page, transport) {
    if (!this.cdp) {
      this.cdp = await page.context().newCDPSession(page);
      await this.cdp.send("WebAuthn.enable");
    }
    const options = { protocol: "ctap2", ctap2Version: "ctap2_1", transport, hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true };
    const { authenticatorId } = await this.cdp.send("WebAuthn.addVirtualAuthenticator", { options });
    const touches = (enabled) => this.cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled });
    return { touches, unplug: () => this.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }) };
  }
}

test("passkeys of Chrome", { skip: ENGINE !== "chromium" }, (t) => {
  const chrome = new Chrome();
  return path(t, eider({ managers: { ann: chrome } }), async (w) => {
    const ann = await w.person("ann");
    const own = await chrome.plugIn(ann.page, "internal");
    await ann.joins();
    await ann.signsIn("ann");
    await ann.makes("shop.example");
    await ann.saved();
    await ann.locks();
    await ann.press("Unlock");
    await ann.isIn();
    await ann.agrees();
    // page asks as it opens
    await ann.goes("Settings");
    await ann.page.getByRole("switch", { name: "Stay unlocked" }).click();
    await ann.page.reload();
    await ann.isIn();

    // one authenticator holds one passkey of a vault, another one the next
    await ann.goes("Settings");
    await ann.press("Add passkey");
    await ann.sees("Provider already in use");
    const plugged = await chrome.plugIn(ann.page, "usb");
    await own.touches(false);
    await ann.press("Add passkey");
    await until(async () => (await ann.rows()).length === 2);
    await ann.saved();
    await own.unplug();
    await ann.locks();
    await ann.press("Unlock");
    await ann.isIn();
    await ann.agrees();

    // nothing at hand that knows this vault: prompt ends, page stays as it was
    await ann.locks();
    await plugged.unplug();
    const strange = await chrome.plugIn(ann.page, "internal");
    await ann.press("Unlock");
    await until(async () => !(await ann.button("Unlock").isDisabled()));
    await ann.isOut();
    await strange.unplug();
    assert.equal(chrome.all.length, 2);
  });
});
