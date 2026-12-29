// Rules of Eider, written from README.md, docs/operations.md and AGENTS.md, never from its code. Judge is one more device of
// everybody: it takes key of their passkey, opens every row that database holds, and reads their vault by the format that is
// promised to stay. It also looks for what nobody but them may ever see.
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Hearing } from "./hearing.mjs";
import { json } from "./world.mjs";

const raw = (text) => Buffer.from(text ?? "", "base64url");
const bytes = (text) => Buffer.byteLength(text ?? "");
/** Of AES-GCM, before and after what is sealed. */
const [IV, TAG] = [12, 16];
const PAGE = { rows: 1000, bytes: 1 << 20 };
/** ms */
const FRESH = 120_000, PROMPT = 10 * 60_000;
const FIELDS = {
  account: { token: "string", email: "string", label: "string", archived: "boolean" },
  alias: { account: "string", created: "number", label: "string", notes: "string", active: "boolean", archived: "boolean" },
};
/** Whose body is read, who may be asked by anybody, and all. */
const READ = new Set(["register/start", "register/finish", "login/finish", "items", "ddg/loginlink", "ddg/login", "ddg/generate", "ddg/status"]);
const ANYBODY = new Set(["register/start", "register/finish", "login/start", "login/finish", "logout", "seal-key"]);
const ROUTES = new Set([...READ, ...ANYBODY, "credentials"]);
const uuid = (id) => id.toString("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");

export class Judge extends Hearing {
  /** by id: { id, dek, rows: [{ text, patch }], passkeys: Map(id, { label, isRemoved, answered }) }, as of last look */
  users = new Map();
  /** by text: when it ends */
  invites = new Map();
  /** by token of cookie: { user, since } */
  #sessions = new Map();
  /** by text: whose, and rows that came before it */
  #cursors = new Map();
  /** by text: { start, end } between which server gave it out */
  #ceremonies = new Map();
  /** name of key that calls to DuckDuckGo are sealed to */
  #sealKey;
  /** all that went over the wire: [where, what] */
  #traffic = [];
  /** what is in vaults, and mailed passphrases */
  #secrets = new Set();
  /** what people typed for server to read: invites, and names of passkeys */
  #told = new Set();
  /** Managers whose passkeys are used here. */
  managers = new Set();

  /** For a database that is taken back later. */
  remembers = () => new Map([...this.users].map(([id, user]) => [id, { ...user, rows: [...user.rows], passkeys: new Map(user.passkeys) }]));

  /** Database is as it was then. */
  returns(users) {
    this.users = users;
    this.#cursors.clear();
    this.ops = [];
  }

  /** Server got another secret: nothing that it signed is worth anything now. */
  forgets() {
    for (const all of [this.#sessions, this.#cursors, this.#ceremonies, this.invites]) all.clear();
    this.#sealKey = undefined;
  }

  /** From command line: with all that they had. */
  deletes(id) {
    const user = this.users.get(id);
    user.isDeleted = true;
    for (const passkey of user.passkeys.values()) passkey.isRemoved = true;
  }

  /** What database holds before server runs. */
  learn() {
    const { rows, passkeys } = this.see();
    for (const { user, id, label, isRemoved, wrapped } of passkeys) {
      const known = this.#user(user);
      known.passkeys.set(id, { label, isRemoved });
      known.dek ??= this.#unwrap(id, raw(wrapped));
    }
    for (const { user, text } of rows) this.#user(user).rows.push({ text, patch: this.#read(this.users.get(user), text) });
  }

  #user(id) {
    if (!this.users.has(id)) this.users.set(id, { id, rows: [], passkeys: new Map() });
    return this.users.get(id);
  }

  says(line) {
    this.#traffic.push(["log", line]);
    super.says(line);
  }

  hears(request, status, got, told) {
    const { path, sent } = request;
    const where = path.startsWith("/api/v1/ddg/") ? "relay" : "wire";
    this.#traffic.push([where, `${path} ${JSON.stringify(request.headers)} ${JSON.stringify(sent)}`]);
    if (path.startsWith("/api/")) this.#traffic.push([where, `answer to ${path} ${JSON.stringify(got)} ${JSON.stringify(told?.headers)}`]);
    for (const text of [sent?.invite, sent?.label]) if (text) this.#told.add(text).add(text.trim());
    if (got?.ceremony) this.#ceremonies.set(got.ceremony, { start: request.start, end: performance.now() });
    if (got?.kid) this.#sealKey = got.kid;
    if (status === 200 && path.endsWith("/finish")) {
      const id = sent.credential.id, [token] = told.headers["set-cookie"]?.[0].match(/(?<=^eider_session=)[^;]+/) ?? [];
      const user = this.#user(got.user_id);
      user.dek ??= this.#unwrap(id, raw(sent.wrapped_dek ?? got.wrapped_dek));
      this.#sessions.set(token, { user: got.user_id, since: performance.now() });
      if (!/; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/.test(told.headers["set-cookie"][0])) this.odd.push(`cookie: ${told.headers["set-cookie"][0].replace(token, "...")}`);
    }
    if (status === 200 && request.method === "GET" && path.startsWith("/api/v1/items")) {
      const place = this.#place(path);
      if (place) this.#cursors.set(got.cursor, { user: this.#session(request.headers)?.user.id, before: place.before + got.items.length });
    }
    super.hears(request, status, got, told);
    if (status === 200 && path.endsWith("/login/finish")) this.users.get(got.user_id).passkeys.get(sent.credential.id).answered = this.#ceremonies.get(sent.ceremony);
  }

  // --- vault, by format that is promised to stay

  /** Data key, as passkey `id` wraps it. Undefined if its manager is a stranger. */
  #unwrap(id, wrapped) {
    for (const manager of this.managers) {
      const passkey = manager.all.find((mine) => mine.id.toString("base64url") === id);
      if (!passkey) continue;
      const prf = manager.output(passkey.secret, createHash("sha256").update("eider prf v1").digest());
      const kek = Buffer.from(hkdfSync("sha256", prf, "", "eider kek v1", 32));
      const wrap = createDecipheriv("id-aes256-wrap", kek, Buffer.alloc(8, 0xa6));
      return Buffer.concat([wrap.update(wrapped), wrap.final()]);
    }
  }

  /** What one row says. */
  #read({ id, dek }, text) {
    const sealed = raw(text), length = sealed.length - IV - TAG;
    if (length < 256 || length % 256) this.odd.push(`row of ${sealed.length} bytes: its length tells what is in it`);
    if (!dek) return;
    const open = createDecipheriv("aes-256-gcm", dek, sealed.subarray(0, IV)).setAAD(Buffer.from(id)).setAuthTag(sealed.subarray(-TAG));
    const patch = JSON.parse(Buffer.concat([open.update(sealed.subarray(IV, -TAG)), open.final()]).toString());
    const kind = "alias" in patch ? "alias" : "account";
    assert.deepEqual(Object.keys(patch).sort(), [kind, "set"].sort());
    for (const [name, value] of Object.entries(patch.set)) {
      assert.ok(typeof value === FIELDS[kind][name] || (name === "active" && value === null), `${kind}.${name} is ${JSON.stringify(value)}`);
      if (typeof value === "string" && name !== "account") this.hides(value);
    }
    this.hides(patch[kind]);
    return patch;
  }

  /** Row as any device of theirs would send it. */
  seals(user, patch) {
    const plain = Buffer.from(JSON.stringify(patch)), iv = randomBytes(IV);
    const seal = createCipheriv("aes-256-gcm", this.users.get(user).dek, iv).setAAD(Buffer.from(user));
    const padded = Buffer.concat([plain, Buffer.alloc(256 - (plain.length % 256), " ")]);
    return Buffer.concat([iv, seal.update(padded), seal.final(), seal.getAuthTag()]).toString("base64url");
  }

  /** Must not be seen outside vault. Address and username: outside calls that go to DuckDuckGo. */
  hides(text) {
    // shorter ones are anywhere by chance
    if (text.length >= 5) this.#secrets.add(text);
  }

  /** What every device of theirs shows once it has all rows: newest value of a field counts, but an alias keeps its first account
   * and time. A row that came twice counts once. Newest alias first. */
  vault(user) {
    const accounts = new Map(), aliases = new Map(), seen = new Set();
    for (const { text, patch } of this.users.get(user).rows) {
      if (!patch || seen.has(text)) continue;
      seen.add(text);
      if (patch.account && !patch.alias) accounts.set(patch.account, { ...accounts.get(patch.account), ...patch.set });
      else {
        const known = aliases.get(patch.alias);
        aliases.set(patch.alias, { ...known, ...patch.set, ...(known && { account: known.account ?? patch.set.account, created: known.created ?? patch.set.created }) });
      }
    }
    const whole = ([, fields], needed) => needed.every((name) => fields[name] !== undefined);
    return {
      id: user,
      accounts: [...accounts].filter((a) => whole(a, ["token"])).map(([username, fields]) => ({ username, email: "", label: "", archived: false, ...fields })),
      aliases: [...aliases].filter((a) => whole(a, ["account", "created"])).map(([address, fields]) => ({ address, label: "", notes: "", active: null, archived: false, ...fields })).reverse(),
    };
  }

  // --- requests

  /** Where page of rows begins. Undefined: no place that server gave out. */
  #place(path) {
    const cursor = new URL(path, "http://x").searchParams.get("cursor");
    return cursor === null ? { before: 0 } : this.#cursors.get(cursor);
  }

  /** Whose request, and since when they are signed in. */
  #session({ cookie = "" }) {
    const session = this.#sessions.get(cookie.match(/(?:^|; )eider_session=([^;]+)/)?.[1]);
    const user = this.users.get(session?.user);
    return user && [...user.passkeys.values()].some((p) => !p.isRemoved) ? { user, age: performance.now() - session.since } : undefined;
  }

  /** What docs say to a request: which statuses, what is in answer, what changes. */
  rule(request) {
    const { method, path, sent, headers } = request, { pathname, searchParams: asked } = new URL(path, "http://x");
    const ok = (check, change) => ({ statuses: [200], check, change });
    const no = (...statuses) => ({ statuses });
    if (!pathname.startsWith("/api/")) return no(200, 304);
    if (method !== "GET" && headers.origin !== this.w.origin) return no(403);
    const session = this.#session(headers), at = pathname.slice("/api/v1/".length), [, id, act] = at.match(/^credentials\/([^/]+)\/(\w+)$/) ?? [];
    if (!["rename", "revoke"].includes(act) && !ROUTES.has(at)) return no(404);
    // who asks comes before what they ask
    const isOpen = ANYBODY.has(at);
    if (!isOpen && !session) return no(401);
    if (act === "rename" || (method === "POST" && READ.has(at))) {
      if (request.size > (isOpen ? 64 << 10 : 2 << 20)) return no(413);
      if (sent === undefined || !/^application\/json/i.test(headers["content-type"])) return no(400);
    }
    const user = session?.user;
    /** "yes", "no", or undefined on the edge. */
    const isFresh = !session || session.age > FRESH + 2000 ? "no" : session.age < FRESH - 2000 ? "yes" : undefined;
    if (act) return this.#changes({ user, isFresh }, id, act, sent);
    const known = (id) => [...this.users.values()].flatMap((user) => (user.passkeys.has(id) ? [{ ...user.passkeys.get(id), user }] : []))[0];
    switch (at) {
      case "login/start": case "seal-key": return ok();
      case "logout": return no(204);
      case "register/start": {
        const isGood = sent.invite === undefined ? isFresh : this.invites.get(sent.invite.trim()) > Date.now() ? "yes" : "no";
        return isGood === "yes" ? ok() : isGood === "no" ? no(401) : no(200, 401);
      }
      case "login/finish": {
        const asked = this.#ceremonies.get(sent.ceremony), passkey = known(sent.credential?.id), last = passkey?.answered;
        if (!asked || performance.now() - asked.start > PROMPT) return no(400);
        if (passkey && sent.user_id && sent.user_id !== passkey.user.id) return no(400);
        if (!passkey || passkey.isRemoved) return no(401);
        // passkey takes only a challenge newer than its last, by server's clock
        if (asked === last || asked.end < last?.start) return no(400);
        const mayBeOlder = asked.start < last?.end + 2;
        return { statuses: mayBeOlder ? [200, 400] : [200], check: (got) => assert.equal(got.user_id, passkey.user.id) };
      }
      case "register/finish": {
        if (!this.#ceremonies.has(sent.ceremony)) return no(400);
        const id = sent.credential?.id;
        // once is enough
        if (known(id)) return no(401, 409);
        const theirs = uuid([...this.managers].flatMap((m) => m.all).find((p) => p.id.toString("base64url") === id)?.user ?? Buffer.alloc(16));
        return ok((got) => assert.equal(got.user_id, theirs), { kind: "passkey", user: theirs, id, label: sent.label });
      }
      case "credentials":
        return ok((got) => {
          const listed = got.map((p) => [p.id, p.label, p.revoked_ms !== null]), may = this.#passkeys(user).map((all) => [...all].map(([id, p]) => [id, p.label, p.isRemoved]));
          if (!may.some((all) => isDeepStrictEqual(all, listed))) assert.deepEqual(listed, may.at(-1));
        });
      case "items": {
        if (method === "POST") {
          const length = /^[\w-]+$/.test(sent.ciphertext) ? raw(sent.ciphertext).length : 0;
          return length && length <= 32 * 1024 ? { statuses: [204], change: { kind: "row", user: user.id, text: sent.ciphertext } } : no(400);
        }
        const from = this.#place(path);
        // cursor is a place in one vault. Its begin is same in all.
        if (!from || (from.before && from.user !== user.id)) return this.isReturned ? no(200, 400) : no(400);
        return ok((got) => this.#isPage(got, user, from.before));
      }
      case "ddg/loginlink": return /^\w{1,64}$/.test(sent.username) ? no(204, 429, 502) : no(400, 429);
      default: return sent.sealed?.startsWith(`${this.#sealKey}.`) ? no(200, 429, 502) : no(400, 429);
    }
  }

  /** What their passkeys may be now: as of last look, and with each change since. Nobody was told of some: these may be made or not. */
  #passkeys({ id: owner, passkeys }) {
    let may = [passkeys];
    for (const { kind, user, id, label, ok } of this.ops) {
      if (user !== owner || kind === "row") continue;
      const now = may.map((all) => new Map(all).set(id, { ...all.get(id), ...(kind === "removal" ? { isRemoved: true } : { label }), ...(kind === "passkey" && { isRemoved: false }) }));
      may = ok ? now : [...may, ...now];
    }
    return may;
  }

  /** Change to one passkey. */
  #changes({ user, isFresh }, id, act, { label } = {}) {
    const no = (...statuses) => ({ statuses }), passkey = user.passkeys.get(id), name = label?.trim();
    if (act === "revoke" && isFresh === "no") return no(401);
    if ((act === "rename" && (!name || bytes(name) > 256 || name.includes("\0"))) || !/^[\w-]+$/.test(id)) return no(400);
    if (!passkey || passkey.isRemoved) return no(404);
    if (act === "rename") return { statuses: [204], change: { kind: "name", user: user.id, id, label: name } };
    if ([...user.passkeys.values()].filter((p) => !p.isRemoved).length === 1) return no(400);
    return { statuses: isFresh ? [204] : [204, 401], change: { kind: "removal", user: user.id, id } };
  }

  /** Rows after a place: those that judge has seen there, then such as were sent since its last look. */
  #isPage(got, { id, rows }, before) {
    const page = got.items.map((row) => row.ciphertext), known = rows.slice(before).map(({ text }) => text), end = before + page.length;
    assert.deepEqual(page.slice(0, known.length), known.slice(0, page.length));
    const sent = this.ops.filter((op) => op.kind === "row" && op.user === id), saved = sent.filter((op) => op.ok);
    for (const text of page.slice(known.length)) assert.ok(sent.some((op) => op.text === text), "a row that nobody sent");
    if (got.more) assert.ok(end < rows.length + sent.length, `${end} rows, and more are said to come`);
    else assert.ok(end >= rows.length + saved.length, `${end} rows, not ${rows.length} and ${saved.length} more`);
    const size = page.slice(0, -1).reduce((sum, text) => sum + raw(text).length, 0);
    assert.ok(page.length <= PAGE.rows && size < PAGE.bytes, `page of ${page.length} rows`);
    if (got.more) assert.ok(page.length === PAGE.rows || size + raw(page.at(-1)).length >= PAGE.bytes, "page ends early");
  }

  // --- database

  see() {
    const ask = (text) => json(this.w.psql(text)) ?? [];
    const plain = (column) => `translate(encode(${column}, 'base64'), E'+/=\\n', '-_')`;
    return {
      rows: ask(`SELECT json_agg(json_build_object('user', user_id, 'text', ${plain("ciphertext")}) ORDER BY seq) FROM items`),
      passkeys: ask(`SELECT json_agg(json_build_object('user', user_id, 'id', ${plain("id")}, 'label', label, 'isRemoved', revoked_at IS NOT NULL, 'wrapped', ${plain("wrapped_dek")}) ORDER BY created_at) FROM credentials`),
    };
  }

  async compare({ rows, passkeys }, ops) {
    this.#traffic.push(["database", JSON.stringify([rows.map(({ text }) => raw(text).toString("latin1")), passkeys])]);
    // same row may have been sent twice: one that somebody was told of comes first
    const left = new Set([...ops].sort((a, b) => Boolean(b.ok) - Boolean(a.ok)));
    const explain = (fits) => {
      const op = [...left].find(fits);
      left.delete(op);
      return op;
    };
    for (const id of new Set([...this.users.keys(), ...rows.map((r) => r.user), ...passkeys.map((p) => p.user)])) {
      const odd = (what) => this.odd.push(`vault of ${id.slice(0, 8)}: ${what}`);
      const user = this.#user(id), theirs = rows.filter((r) => r.user === id);
      if (user.isDeleted) {
        if (theirs.length || passkeys.some((p) => p.user === id)) odd("was deleted, and is there");
        continue;
      }
      user.rows.forEach(({ text }, i) => theirs[i]?.text !== text && odd(`row ${i + 1} is not what it was`));
      let before = 0;
      for (const { text } of theirs.slice(user.rows.length)) {
        const isIt = (op) => op.kind === "row" && op.user === id && op.text === text, sent = ops.filter(isIt);
        if (explain(isIt)) {
          // each tab sends what waits in their browser, so any of these may have saved it
          if (Math.max(...sent.map((op) => (op.ok ? op.end : Infinity))) < before) odd("has a row before one that was sent earlier");
          before = Math.min(...sent.map((op) => op.start));
        } else odd("has a row that nobody sent");
        this.tells("a row", () => user.rows.push({ text, patch: this.#read(user, text) }));
      }
      const now = new Map(passkeys.filter((p) => p.user === id).map((p) => [p.id, p]));
      for (const known of user.passkeys.keys()) if (!now.has(known)) odd("has lost a passkey");
      for (const [key, { label, isRemoved }] of now) {
        const known = user.passkeys.get(key) ?? explain((op) => op.kind === "passkey" && op.id === key);
        if (!known) odd("has a passkey that nobody made");
        if (isRemoved && !known?.isRemoved && !explain((op) => op.kind === "removal" && op.id === key)) odd(`lost ${label}, and nobody removed it`);
        const names = [known?.label, ...ops.filter((op) => op.kind === "name" && op.id === key).map((op) => op.label)];
        if (!names.includes(label)) odd(`calls a passkey ${label}`);
        user.passkeys.set(key, { ...known, label, isRemoved });
      }
    }
    for (const op of left) if (op.ok && op.kind !== "name") this.odd.push(`${op.kind} was said to be saved, and is not there`);
  }

  /** What nobody may see is nowhere, and DuckDuckGo knows of each alias what vault says. */
  settles() {
    const { duck } = this.w;
    this.odd.push(...duck.refused.splice(0).map((why) => `DuckDuckGo does not know: ${why}`));
    const usernames = [...this.users].flatMap(([id, { isDeleted }]) => (isDeleted ? [] : this.vault(id).accounts.map((a) => a.username)));
    const open = new Set([...usernames, ...duck.accounts.keys(), ...[...duck.accounts.keys(), ...duck.addresses.keys()].map((name) => `${name}@duck.com`)]);
    for (const secret of this.#secrets) {
      if (this.#told.has(secret)) continue;
      const forms = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)];
      const [where, what] = this.#traffic.find(([where, what]) => !(where === "relay" && open.has(secret)) && forms.some((form) => what.includes(form))) ?? [];
      if (where) this.odd.push(`${JSON.stringify(secret)} is in the ${where}: ${what.slice(0, 100)}`);
    }
    if (this.isRandom) return;
    for (const [id, { isDeleted }] of this.users) {
      if (isDeleted) continue;
      for (const { address, account, active } of this.vault(id).aliases) {
        const known = duck.addresses.get(address.replace("@duck.com", ""));
        const isTheirs = known?.account === account;
        if (active === null ? isTheirs : !isTheirs || known.active !== active) this.odd.push(`vault says ${account}, ${active} of ${address}, and DuckDuckGo ${JSON.stringify(known)}`);
      }
    }
  }
}
