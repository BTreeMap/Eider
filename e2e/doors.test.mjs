// What nobody may do: act for somebody else, use a sign-in twice, call from another site, or send what is no request.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { buffer } from "node:stream/consumers";
import { eider } from "./app.mjs";
import { json, path, tell } from "./world.mjs";

/** As a program, not as a browser: with these headers and no other. */
const asks = (w, method, path, { cookie = "", origin = w.origin, body, type = "application/json" } = {}) =>
  new Promise((done, fail) => {
    const text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const headers = { ...(cookie && { cookie }), ...(origin && { origin }), ...(text !== undefined && { "content-type": type, "content-length": Buffer.byteLength(text) }) };
    const ask = http.request(w.origin + path, { method, headers }, async (r) => done({ status: r.statusCode, headers: r.headers, body: json(await buffer(r)) }));
    ask.on("error", fail);
    ask.end(text);
  });
const cookieOf = async (person) => (await person.page.context().cookies()).filter((c) => c.name === "eider_session").map((c) => `${c.name}=${c.value}`)[0];
const API = "/api/v1";
const ROUTES = [["GET", "/items"], ["POST", "/items", { ciphertext: "AAAA" }], ["GET", "/credentials"], ["POST", "/credentials/AAAA/revoke"], ["POST", "/credentials/AAAA/rename", { label: "x" }], ["POST", "/register/start", {}], ["POST", "/ddg/loginlink", { username: "ann" }], ["POST", "/ddg/login", { username: "ann", sealed: "x.y" }], ["POST", "/ddg/generate", { sealed: "x.y" }], ["POST", "/ddg/status", { address: "a@duck.com", sealed: "x.y" }]];

test("callers without a session", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins();
  w.judge.expect("40");
  const good = await cookieOf(ann), [name, token] = good.split("="), invite = await w.invites();
  const flipped = (at) => token.slice(0, at) + (token[at] === "A" ? "B" : "A") + token.slice(at + 1);
  const { body: { ceremony } } = await asks(w, "POST", `${API}/login/start`, { body: {} });
  for (const cookie of [undefined, `${name}=`, `${name}=${flipped(5)}`, `${name}=${flipped(token.length - 4)}`, `${name}=${token.slice(0, -8)}`, `${name}=${invite}`, `${name}=${ceremony}`, `x${good}`]) {
    for (const [method, path, body] of ROUTES) {
      const { status, body: said } = await asks(w, method, API + path, { cookie, body });
      assert.deepEqual([status, said], [401, { error: "unauthorized" }], `${method} ${path} with ${cookie}`);
    }
  }
  assert.equal((await asks(w, "GET", `${API}/items`, { cookie: `a=b; ${good}; c=d` })).status, 200);
  assert.equal(w.duck.asked.length, 0);
}));

test("other sites, and other people", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), joe = await (await w.person("joe")).joins();
  await ann.signsIn("ann");
  await joe.signsIn("joe");
  w.judge.expect("40", "413");
  const [annes, joes] = [await cookieOf(ann), await cookieOf(joe)];
  // browser sends cookie along from a page on another port, too: it is same site
  for (const origin of ["", "null", "https://evil.example", w.origin.replace(/\d+$/, "1"), `${w.origin}.evil.example`])
    for (const [method, path, body] of [...ROUTES, ["POST", "/logout"], ["POST", "/login/start", {}]]) {
      if (method === "GET") continue;
      const { status, body: said } = await asks(w, method, API + path, { cookie: annes, origin, body });
      assert.deepEqual([status, said], [403, { error: "forbidden" }], `${path} from ${origin}`);
    }
  // what is somebody else's is not there
  const { body: [his] } = await asks(w, "GET", `${API}/credentials`, { cookie: joes });
  for (const [path, body] of [[`/credentials/${his.id}/revoke`], [`/credentials/${his.id}/rename`, { label: "mine" }]]) assert.equal((await asks(w, "POST", API + path, { cookie: annes, body })).status, 404);
  const { body: page } = await asks(w, "GET", `${API}/items`, { cookie: joes });
  assert.equal(page.items.length, 1);
  assert.deepEqual((await asks(w, "GET", `${API}/items?cursor=${page.cursor}`, { cookie: annes })).body, { error: "cursor" });
  assert.equal((await asks(w, "GET", `${API}/items?cursor=AAAA`, { cookie: annes })).status, 400);
}));

test("a sign-in that somebody has listened to", (t) => path(t, eider(), async (w) => {
  const heard = [], hears = w.judge.asks.bind(w.judge);
  w.judge.asks = (request) => (heard.push(request), hears(request));
  const ann = await (await w.person("ann")).joins();
  await ann.locks();
  await ann.press("Unlock");
  await ann.isIn();
  w.judge.expect("40");
  // same answer again opens nothing, neither for a new passkey nor for a sign-in
  for (const [end, refused] of [["/register/finish", 401], ["/login/finish", 400]]) {
    const { sent } = heard.findLast(({ path }) => path.endsWith(end));
    const { status, headers } = await asks(w, "POST", API + end, { body: sent });
    assert.equal(status, refused, end);
    assert.equal(headers["set-cookie"], undefined);
  }
  // answer to a newer question ends all older ones
  const ask = async () => (await asks(w, "POST", `${API}/login/start`, { body: {} })).body;
  const [older, newer] = [await ask(), await ask()];
  const answers = ({ options }) => ann.page.evaluate(async ({ publicKey: { challenge, rpId } }) => {
    const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const text = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    const { id, rawId, response } = await navigator.credentials.get({ publicKey: { challenge: bytes(challenge), rpId } });
    return { id, rawId: text(rawId), type: "public-key", extensions: {}, response: Object.fromEntries(Object.entries(response).map(([k, v]) => [k, text(v)])) };
  }, options);
  const finish = async (asked) => (await asks(w, "POST", `${API}/login/finish`, { body: { ceremony: asked.ceremony, credential: await answers(asked) } })).status;
  assert.equal(await finish(newer), 200);
  assert.equal(await finish(older), 400);
}));

test("requests that nobody would send", (t) => path(t, eider(), async (w) => {
  const ann = await (await w.person("ann")).joins(), cookie = await cookieOf(ann);
  w.judge.expect("4");
  const { body: [{ id }] } = await asks(w, "GET", `${API}/credentials`, { cookie });
  const rename = `/credentials/${id}/rename`;
  for (const [path, body, status, more] of [
    ["/items", { ciphertext: "" }, 400], ["/items", { ciphertext: "!" }, 400], ["/items", {}, 400], ["/items", "{", 400], ["/items", { ciphertext: "A".repeat(44_000) }, 400],
    ["/items", { ciphertext: "AAAA" }, 400, { type: "text/plain" }], ["/items", { ciphertext: "A".repeat(2 << 20) }, 413],
    ["/login/finish", { ceremony: "A".repeat(64 << 10) }, 413], ["/login/finish", { ceremony: "AAAA", credential: {} }, 400], ["/register/start", { invite: "AAAA" }, 401],
    [rename, { label: " " }, 400], [rename, { label: "x".repeat(257) }, 400], [rename, { label: "a\0b" }, 400], [`/credentials/!/rename`, { label: "x" }, 400],
    ["/ddg/loginlink", { username: "ann&otp=1" }, 400], ["/ddg/generate", { sealed: "x" }, 400], ["/ddg/generate", { sealed: "x.AAAA" }, 400],
  ]) {
    const said = await asks(w, "POST", API + path, { cookie, body, ...more });
    assert.equal(said.status, status, `${path} ${JSON.stringify(body).slice(0, 60)}`);
    assert.equal(typeof said.body?.error, "string");
  }
  for (const path of ["/nothing", "/items/1", "/ddg/addresses"]) assert.equal((await asks(w, "GET", API + path, { cookie })).status, 404);
  // name at its limit, in letters of three bytes
  assert.equal((await asks(w, "POST", API + rename, { cookie, body: { label: "\u65e5".repeat(85) } })).status, 204);
}));

test("bytes that are no request", (t) => path(t, eider(), async (w) => {
  const { api } = w.ports;
  for (const bytes of ["\0\0\0\0", "GET\r\n\r\n", "GET / HTTP/9.9\r\n\r\n", `GET / HTTP/1.1\r\nHost: x\r\n${"X: y\r\n".repeat(200)}\r\n`, `GET /${"x".repeat(70_000)} HTTP/1.1\r\n\r\n`]) assert.match(await tell(api, bytes), /^(HTTP\/1\.[01] (4\d\d|505)|$)/, bytes.slice(0, 40));
  // request that never ends does not hold up a stop
  const line = net.connect(api, "127.0.0.1");
  line.on("error", () => {});
  line.write(`POST ${API}/login/start HTTP/1.1\r\nHost: x\r\nOrigin: ${w.origin}\r\nContent-Type: application/json\r\nContent-Length: 10\r\n\r\n{`);
  await tell(api, "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
  const start = Date.now();
  await w.kill("SIGTERM");
  assert.ok(Date.now() - start < 8000, `stopped after ${Date.now() - start} ms`);
  await w.boot();
}));
