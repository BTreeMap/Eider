# Tests

Every test starts from what somebody relies on, and asks for evidence that comes from somewhere else than the code under test.

| Target | What it covers | How it runs |
|---|---|---|
| `e2e/` | People with browsers, passkeys and Duck accounts, and the command line, against the program as it is released | `node --test` |
| Unit tests in `src/` | Keys, tokens, sealed fields, settings, stored passkeys of earlier releases | `cargo test` |
| `integration` | The API with a real database and a software authenticator: sessions, passkeys, the order and the limits of rows, the relay, and how often each request asks the database | `cargo test --all-features` |
| Unit tests in `frontend/src/` | Encryption, the vault's model, synchronization, site names | `npm test` |
| `verify/` | Proofs of the protocols and of the time checks; see [verify/README.md](../verify/README.md) | `verify/run.sh` |

The tests need PostgreSQL 18 or later. `DATABASE_URL` names a database for `cargo test`, which fills it, and whose user may create others for `e2e/`. The server below keeps its data in memory, so no test waits for the disk.

```bash
docker run -d --name eider-test-db -p 127.0.0.1:5432:5432 --tmpfs /memory -e PGDATA=/memory \
  -e POSTGRES_PASSWORD=postgres postgres:18-alpine
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
cargo test --all-features
```

## End-to-end tests

They start the server and, around it, everything that it has in a deployment: a stand-in for DuckDuckGo that answers as the real service does, a proxy, and browsers of several people with several devices, tabs and passkey providers. All of it runs on one machine with Node.js, `psql` and `openssl`, and needs no internet. People use Chromium or Firefox on a computer, or WebKit, the engine of Safari, on an iPhone's screen.

A judge decides what is right. It hears every request that a browser sends and every answer, and has each person's passkeys, so it can open the vaults as their owners do. It keeps its own record of every vault from the rules in `docs/`, and never looks into the server's or the page's code. Whoever made a change is no witness of it, so the judge decrypts the stored rows itself and compares what every page shows with them. It also reports any secret that a request shows in clear. When a flow ends, the server is stopped and started again, and everything has to be as before.

| File | What it plays |
|---|---|
| `aliases` | Create, find, edit, switch off, archive, export; several Duck accounts; mistakes; long lists |
| `devices` | A change on one device seen on another, several tabs, notes however one leaves them, no network, Lock |
| `passkeys` | A second passkey, a removed one, prompts that come to nothing, providers without PRF, what a browser keeps |
| `chrome` | The passkeys that Chrome's own virtual authenticators hold, in Chromium only |
| `later` | Changes of passkeys that need a new sign-in after two minutes |
| `people` | Two people at one computer, a computer left without a word, an access proxy in front |
| `outages` | Answers that get lost, a database that goes away, a server that is killed or gets another secret, DuckDuckGo in trouble |
| `stored` | A vault of an earlier release, and a database that comes back from a backup |
| `doors` | Callers without a session, other sites, a sign-in that was logged, requests and bytes that no page sends |
| `page` | Files of the page: compression, and how long browsers and proxies may keep them |
| `cli` | Every command |
| `random` | People who press and type at random, all at once, while answers get lost, the database goes away and the server is killed |

```bash
cargo build --release
(cd e2e && npm ci && npx playwright-core install chromium firefox webkit)
node --test 'e2e/*.test.mjs'
```

`EIDER` names another binary, `ENGINE` another browser (`firefox` or `webkit`), and `CHROME` another Chromium. A test that fails prints every request and what each open tab shows, and leaves pictures of them in `e2e/failed/`. Random use takes 40 seconds and prints its seed: `SEED=<number> SECONDS=600 node --test e2e/random.test.mjs` makes the same choices again, for longer. `LAG=300` makes every request and every answer up to 0.3 s late, which shows a test that depends on timing. `e2e/old/` is a vault with test keys that the release of 2026-12-28 stored.

## CI

- Every pull request runs all of these. It also builds the image, starts it as the README does, and runs the end-to-end tests in all three browsers with the binary from it.
- On `main`, the same checks run on the image that is then published.
