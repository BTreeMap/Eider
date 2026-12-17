# AGENTS.md

Eider is a self-hosted DuckDuckGo Email Protection panel: a Rust/Axum server with a React/Vite frontend embedded via `rust-embed`, backed by PostgreSQL only. The server stores ciphertext it cannot read; the browser holds every key.

## Commands

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration
cd frontend && npm ci && npm run verify   # lint, test, build
```

Cargo embeds `frontend/dist` as built; run `npm run build` first, or the server serves a placeholder page. Integration tests need PostgreSQL 18 (`docker compose up -d postgres` plus a published port, or the CI service).

## Layout

| Path | Concern |
|---|---|
| `src/token.rs` | Every signed token: base64url(json ‖ blake3 mac16), optional expiry |
| `src/seal.rs` | HPKE open of sealed relay fields, sealed replies |
| `src/keys.rs` | All keys derived from `EIDER_SERVER_SECRET` with `blake3::derive_key` |
| `src/auth.rs` | Passkey ceremonies carried in signed tokens, session cookie |
| `src/db/` | Schema (`schema.sql`, applied idempotently on boot) and queries |
| `src/api/` | Routes: auth, vault sync, relay, embedded assets |
| `src/ddg.rs` | DuckDuckGo API client |
| `frontend/src/lib/` | Pure core, tested with `node --test`: crypto, sealing, vault model |
| `frontend/src/` | Runtime: API client, passkeys, relay, encrypted sync, screens |
| `frontend/icon/mark.svg` | Single icon source; `frontend/scripts/icons.sh` regenerates `public/` icons |

## Invariants

- The server never sees plaintext vault data, PRF output, KEKs or DEKs. Passkey JSON sent to the server is built field by field.
- Items are append-only. No UPDATE, DELETE or TRUNCATE on `items`; no DELETE or TRUNCATE on `credentials`. Triggers enforce it.
- Passkeys (via PRF) are the only way to open a vault. There is no recovery code or other bypass; a user exists while they have a credential row.
- No deployment exists yet. Change the schema and API to what is right, with no migrations or backward compatibility, until the owner says a deployment exists.
- No alias deactivation in the UI. If it is ever added, it is a flag on a permanent record.
- No per-session or per-request server state. Ceremonies, cursors, sessions and invites are signed tokens.
- Sessions are issued only right after a passkey assertion and carry `iat`. Adding or revoking a passkey requires a session younger than `FRESH_TTL` (`FreshSession`); nothing refreshes a session without an assertion. One active passkey always remains.
- Browser crypto and the wire format use standard primitives (WebCrypto, HPKE RFC 9180). Server-internal hashing, MACs and KDFs use BLAKE3.
- `frontend/src/lib/` imports nothing outside itself and carries `.ts` extensions so tests run unbundled.
- The sealed envelope format is pinned by `seal::tests::opens_browser_envelope`; regenerate it from `frontend/src/lib/seal.ts` when the format changes on purpose.

## Style

- Make invalid states unrepresentable; one implementation per concern; add an abstraction only for a second real use.
- Comments are rare: only what the code cannot say, a few words. No doc comments that restate names.
- Keep files small and single-purpose. Every line is maintenance; prefer deleting to adding.
- Dependencies at latest stable; official actions pinned to `v{major}`.
- UI follows a dark-first system: black canvas, white primary actions, translucent gray surfaces; accent colors (`danger`, `pending`, `success`, `info` in `index.css`) mark state only. Sentence case everywhere.

## Commits

Conventional Commits, imperative, capitalized subject of 70 characters or fewer, body wrapped at 72 saying why. See the `git-commit` skill in [BTreeMap/SKILLs](https://github.com/BTreeMap/SKILLs) (not vendored: this repository uses SHA-256 objects, which cannot hold a SHA-1 submodule). Keep commits small and each one building. End every commit with:

```text
Co-authored-by: Joe Fang <25814618+MinecraftFuns@users.noreply.github.com>
Co-Authored-By: Claude <noreply@anthropic.com>
```

No tool, session or tracking links in commit messages.
