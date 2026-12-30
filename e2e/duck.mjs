// DuckDuckGo's email service, as its browser extension and its apps use it. Eider's server reaches it by a proxy that takes every
// name here, and trusts a certificate that is made for it.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join } from "node:path";
import { PATIENT } from "./world.mjs";

const HOST = "quack.duckduckgo.com";
const WORDS = "amaze gem spider quiet lake heron river stone maple cedar ember flint grove harbor iris jade kelp lunar moss north olive pearl quartz raven slate thorn umber violet willow zephyr".split(" ");
/** App of theirs that Eider passes itself off as. */
const AGENT = /^Mozilla\/5\.0 \(Linux; Android \d+\).* DuckDuckGo\/5 /;

export class Duck {
  /** by username: { inbox, token, passphrase }. Passphrase is there once it was mailed. */
  accounts = new Map();
  /** by address without @duck.com: { account, active } */
  addresses = new Map();
  /** what it was asked wrongly */
  refused = [];
  /** What becomes of next requests that fit: a status, "nothing" (it is done, and nobody is told) or "words" (no JSON). */
  #troubles = [];
  #sockets = new Set();
  asked = [];

  constructor(note) {
    this.note = note;
  }

  async start(folder) {
    const [key, cert] = [join(folder, "duck.key"), join(folder, "duck.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`, "-addext", "basicConstraints=critical,CA:FALSE"], { stdio: "ignore" });
    this.service = https.createServer({ ...PATIENT, key: readFileSync(key), cert: readFileSync(cert) }, (q, r) => this.#answer(q, r));
    this.proxy = http.createServer().on("connect", ({ url }, near) => {
      if (url !== `${HOST}:443`) return this.#refuses(`a way to ${url}`), near.destroy();
      const far = net.connect(this.service.address().port, "127.0.0.1", () => near.write("HTTP/1.1 200 OK\r\n\r\n"));
      for (const [end, other] of [[near, far], [far, near]]) {
        this.#sockets.add(end);
        end.pipe(other);
        end.on("error", () => {}).on("close", () => this.#sockets.delete(end) && other.destroy());
      }
    });
    for (const server of [this.service, this.proxy]) await once(server.listen(0, "127.0.0.1"), "listening");
    /** Settings that bring server here. */
    this.env = { HTTPS_PROXY: `http://127.0.0.1:${this.proxy.address().port}`, SSL_CERT_FILE: cert };
  }

  stop() {
    for (const socket of this.#sockets) socket.destroy();
    this.service.close();
    this.proxy.close();
  }

  knows(username) {
    this.accounts.set(username, { inbox: `${username}@example.org`, token: randomUUID().replaceAll("-", "") });
  }

  /** Next request that fits gets this in place of an answer. */
  fails = (pattern, how) => this.#troubles.push({ pattern, how });

  /** Person signs out everywhere: token is worth nothing from now on. */
  revokes = (username) => (this.accounts.get(username).token = randomUUID().replaceAll("-", ""));

  #refuses(why) {
    this.refused.push(why);
  }

  #answer(q, r) {
    const { pathname, searchParams } = new URL(q.url, `https://${HOST}`), asked = Object.fromEntries(searchParams);
    const line = `${q.method} ${pathname}`;
    this.asked.push(line);
    if (!AGENT.test(q.headers["user-agent"])) this.#refuses(`${line} from ${q.headers["user-agent"]}`);
    const at = this.#troubles.findIndex(({ pattern }) => pattern.test(line));
    const how = at < 0 ? undefined : this.#troubles.splice(at, 1)[0].how;
    this.note(`DuckDuckGo: ${line}${how ? `: ${how}` : ""}`);
    if (typeof how === "number") return void r.writeHead(how, { "content-type": "application/json" }).end("{}");
    const [status, body] = this.#does(line, asked, q.headers.authorization?.replace(/^Bearer /, "")) ?? (this.#refuses(line), [404, {}]);
    if (how === "nothing") return void q.socket.destroy();
    if (how === "words") return void r.writeHead(status, { "content-type": "text/html" }).end("<html>Duck, Duck, Go away</html>");
    r.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  }

  #does(line, { user, otp, address, active }, bearer) {
    const [holder] = [...this.accounts].find(([, { token }]) => token === bearer) ?? [];
    switch (line) {
      case "GET /api/auth/loginlink": {
        const account = this.accounts.get(user);
        if (!account) return [401, { error: "unknown user" }];
        account.passphrase = `${this.#words(4).join(" ")}`;
        return [200, {}];
      }
      case "GET /api/auth/login": {
        const account = this.accounts.get(user);
        if (!account?.passphrase || account.passphrase !== otp) return [401, { error: "invalid otp" }];
        account.passphrase = undefined;
        account.session = randomUUID();
        return [200, { status: "authenticated", token: account.session, user }];
      }
      case "GET /api/email/dashboard": {
        const [username, account] = [...this.accounts].find(([, { session }]) => session && session === bearer) ?? [];
        if (!account) return [401, {}];
        return [200, { invites: [], stats: { addresses_generated: 3 }, user: { access_token: account.token, cohort: "", email: account.inbox, username } }];
      }
      case "POST /api/email/addresses": {
        if (!holder) return [401, { error: "invalid_token" }];
        let made;
        do made = this.#words(3).join("-");
        while (this.addresses.has(made));
        this.addresses.set(made, { account: holder, active: true });
        return [201, { address: made }];
      }
      case "PUT /api/email/addresses": {
        if (!holder) return [401, { error: "invalid_token" }];
        const known = this.addresses.get(address);
        if (known?.account !== holder) return [404, {}];
        known.active = active === "true";
        return [200, { active: known.active }];
      }
    }
  }

  #drawn = 0;
  /** Never same ones twice. */
  #words(n) {
    let i = this.#drawn++ * 7919 + 5;
    return Array.from({ length: n }, () => {
      const word = WORDS[i % WORDS.length];
      i = Math.floor(i / WORDS.length);
      return word;
    });
  }
}
