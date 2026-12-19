# AGENTS.md

Eider: self-hosted DuckDuckGo Email Protection panel. Rust/Axum server, React/Vite frontend embedded via `rust-embed`, PostgreSQL only. Server stores ciphertext it cannot read. Browser holds every key.

## Commands

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration
cd frontend && npm ci && npm run verify   # lint, test, build
PROVERIF=... TLA2TOOLS=... verify/run.sh   # TLC, ProVerif, Kani; see verify/README.md
```

Cargo embeds `frontend/dist` as built. Run `npm run build` first, else server serves placeholder page. Integration tests need PostgreSQL 18+ (`docker compose up -d postgres` plus published port, or CI service).

## Layout

| Path | Concern |
|---|---|
| `src/token.rs` | Every signed token: base64url(json ‖ blake3 mac16), optional expiry |
| `src/seal.rs` | HPKE open of sealed relay fields, sealed replies |
| `src/keys.rs` | All keys derived from `EIDER_SERVER_SECRET` via `blake3::derive_key` |
| `src/auth.rs` | Passkey ceremonies in signed tokens, session claims and freshness, cookie |
| `migrations/` | Schema as sqlx migrations, run on boot under advisory lock |
| `src/db/` | Queries |
| `src/api/` | Routes: auth, vault sync, relay, embedded assets |
| `src/ddg.rs` | DuckDuckGo API client |
| `frontend/src/lib/` | Pure core, tested with `node --test`: crypto, sealing, vault model, sync |
| `frontend/src/` | Runtime: API client, passkeys, relay, encrypted sync, screens |
| `verify/` | Proofs: TLA+ (sync, revoke), ProVerif (vault, auth, relay). `run.sh` runs all plus broken variants |
| `frontend/icon/mark.svg` | Only icon source. `frontend/scripts/icons.sh` regenerates `public/` icons |

## Invariants

- Server never sees plaintext vault data, PRF output, KEKs or DEKs. Build passkey JSON sent to server field by field.
- Items append-only. No UPDATE, DELETE or TRUNCATE on `items`. No DELETE or TRUNCATE on `credentials`. Triggers enforce. One exception: `users::purge` (`eider users delete`) sets `eider.purge` = user id for its transaction; trigger then allows DELETE of that user's rows only. Purge takes `LOCK items IN SHARE MODE` first, so racing append waits, then sees no passkey. No other code sets `eider.purge`.
- Indexes: `credentials` PK `id` (WebAuthn: credential id unique across users), `credentials_user` (`user_id`), `items` PK (`user_id`, `seq`). Every query uses one; hot ones (session check, login, page, count, append) checked with EXPLAIN at 20k users, 400k rows. New query: check plan first. New index only for query that needs it.
- Every save (create or edit) = append one change row (`Patch`): `{"alias"|"account": id, "set": {changed fields}}`. Writers send only changed fields. Identity lives inside plaintext: alias by `Address`, account by `Username` (branded types, built only via `address()`/`username()`). No item ids or versions in plaintext.
- Fold (`apply`, `view`), in server order: each field takes newest value; alias `account` and `created` keep first. Item shows once complete (account: `token`; alias: `account`, `created`); other fields default. Row accepted whole or skipped whole (`parsePatch`); unknown fields and item kinds ignored. Fields only added, never retyped: new meaning = new name. Adding known account again sends fresh credentials only (`signIn`); no separate re-sign-in UI.
- Row on wire: AES-GCM, AAD = user id, plaintext padded to 256-byte buckets. `seq` (bigint) stays server-side except inside signed cursor; client keeps server order via auto-increment IndexedDB keys.
- Passkeys (via PRF) only way to open vault. No recovery code, no other bypass. No users table: user = `user_id` on credential rows; each invite use mints new one. User exists while it has active passkey: session counts only then (`signed_in`), append checks same in its statement. Admin CLI: `eider users list|delete`, needs only `DATABASE_URL`; passkey names printed without control characters.
- Persistent formats: schema, `Patch` JSON and fold rules, retired field names (never reuse: account `label`), row padding and AAD, PRF salt, HKDF info, AES-KW wrap, IndexedDB stores (outbox survives upgrades; db `eider`, store `keys`, record `unlocked` = kept keys), stored `Passkey` JSON (fixtures in `src/db/fixtures/`), rpId.
- Deployment exists (owner confirmed 2026-12-19). Never edit applied migration (checksum mismatch stops boot); schema change = new numbered migration. Other persistent format change: stored data stays readable.
- No alias deactivation in UI. If ever added: flag on permanent record.
- No per-session or per-request server state. Ceremonies, cursors, sessions, invites are signed tokens.
- Issue sessions only right after passkey assertion, never refresh otherwise; sessions carry `iat`. Adding or revoking passkey requires session younger than `FRESH_TTL` (`FreshSession`). Reauth is ordinary sign-in with expected `user_id`; mismatch rejected before cookie issued. Failed or cancelled reauth keeps old session. One active passkey always remains. Passkey prompt and ceremony token share `CEREMONY_TTL` (30 s), login and registration alike.
- Types carry auth. `UserId` built only in `auth`; vault queries take `UserId`. `Asserted` built only by `verify_login`/`verify_registration`; cookie only via `issue_session(&Asserted)`. No new constructors outside `auth`; test-only ones behind `integration` feature.
- Time and input checks are small pure fns with Kani harness (`fresh_at`, `expiry`, `live`, `split_tag`, `within_window`, `duck_local`). New check of that kind: pure fn plus harness plus `kani::cover!`.
- Sync: page rows and cursor saved in one IndexedDB transaction, only if head tag unchanged (`Replica.append`). Never split. Cursor rejected (400 `cursor`, e.g. new secret) = `CursorRejected`: reset once, like count mismatch. Vault view = fold over server rows, then sent, then outbox. Row applies once, at first arrival of its IV (`firstArrivals`): re-posts and replays change nothing.
- Models in `verify/` mirror code. Change auth flow, relay sealing, revoke SQL, page query or sync: update model same commit, run `verify/run.sh`. Each model keeps broken variant that must fail. Sync tests in `frontend/src/lib/sync.test.ts` and `frontend/src/idb.test.ts` mirror `Sync.tla`.
- Browser crypto and wire format use standard primitives (WebCrypto, HPKE RFC 9180). Server-internal hashing, MACs, KDFs use BLAKE3.
- `frontend/src/lib/` imports no app code outside itself (npm packages fine), uses `.ts` extensions so tests run unbundled.
- Runtime image = `scratch` plus static musl `/eider` plus CA bundle, one layer, uid 65532. arm64 binary is non-PIE (Rust aarch64 musl has no static-pie); accepted over glibc, keep musl. Binary writes no files (compose runs it read-only, no capabilities). New runtime file only if binary cannot run without it.
- `seal::tests::opens_browser_envelope` pins sealed envelope format. Format changed on purpose: regenerate from `frontend/src/lib/seal.ts`.

## Style

- Invalid states unrepresentable. One implementation per concern. Abstraction only for second real use.
- Comments rare: only what code cannot say, few words. No doc comments restating names.
- Files small, single-purpose. Every line is maintenance; prefer deleting to adding.
- Dependencies at latest stable. Official actions pinned to `v{major}`.
- UI dark-first: black canvas, white primary actions, translucent gray surfaces. Accent colors (`danger`, `pending`, `success`, `info` in `index.css`) mark state only. Sentence case everywhere.
- Type: body size set once on `body`: 16px on phones (iOS zooms smaller inputs), 14px from `sm`. Only `TITLE` and tags (`text-xs`) differ. Mono takes body size (x-height matches Inter). Hierarchy by color and weight, not size.
- UI vocabulary, never mix: vault = create/unlock/lock (one Lock action, also ends session). Duck account = sign in (same action adds new or refreshes known). Alias = "alias"; create = "New alias"; alias label shown as "Site", next to "Notes". Passkeys have a "Name". Duck account named by its address only (DuckDuckGo fixes it): no rename, no label. Status words from `statusText` only.
- UI text: short, plain, humanized. No tab names in messages (nav has no text).
- Bottom nav icons only, `aria-label` for screen readers. Icon needs caption: wrong icon.
- Tags, labels, buttons one line: `whitespace-nowrap`, or `truncate` plus `title`. Single-column grids use `grid-cols-1`, else long text cannot truncate. Address shown as address plus copy icon. Card rows one control tall (`ROW`). Row-ending control pulled to card text edge (`ROW_ACTION` text, `ROW_ICON` icon). Negative margin = control's own padding; never stack two padding utilities on one element (Tailwind output order picks winner, not class order). Icon only when unambiguous, else short quiet text.
- Forms: `Field` label tied by `htmlFor`; suffix and hint via `aria-describedby`, never inside `<label>`. Primary action full width; quiet secondary actions centered below. Duck address field: user types username, `@duck.com` fixed suffix.
- One active Duck account: no account picker, alias rows omit account. Picker lists addresses; default = this device's last pick, else account of newest alias.
- Archive hides, nothing more (no DuckDuckGo call; archived aliases still forward). Alias archived alone (own toggle, icon) or with its account (`isArchived`; then no own toggle, row says "account archived"). Archived items sit below list behind `Disclosure` ("N archived"); it starts open only when nothing else to show. Search covers archived items; count shows in toggle. Archived accounts: not in picker; all archived = New alias says so and links to accounts.
- Transient state never moves the page. Save status lives in header: hidden until a save takes over 1.5 s (`animate-appear`, CSS delay, no timers), failed save = amber "Not saved", tap retries. Busy button swaps its icon for a spinner, label stays. Spinners `motion-safe`.
- Opinionated behavior = per-device preference with control in Settings "This device". Never synced, never vault data. `localStorage` via `local.ts`: switches `stay`, `prompt` (on unless "off"); `returning` (prompt opens on load, not after Lock; dismissed or blocked prompt leaves button, no error); `account.<userId>` (last pick); `pin.<userId>` (default account from Settings; while set, picks are not remembered).
- Stay unlocked: on unlock, `kept.put(keys)` (IndexedDB, CryptoKeys non-extractable). Page load reopens vault from kept keys before first render. Deleted on Lock, on switch off, or when reopen gets 401 (`Vault.open` rethrows unauthorized; other errors show cached vault). Session cookie (30 days) bounds it.
- Write from alias: DuckDuckGo relay address `recipient_at_domain_alias@duck.com` (`replyAddress`), opened via `mailto()`. Mail must leave from Duck account's forwarding inbox; say so.
- Human docs (README): plain prose for humans, humanize rules. Agent docs (this file): caveman.

## Commits

Conventional Commits. Imperative, capitalized subject, 70 characters max. Body wrapped at 72, says why. See `git-commit` skill in [BTreeMap/SKILLs](https://github.com/BTreeMap/SKILLs) (not vendored: repo uses SHA-256 objects, cannot hold SHA-1 submodule). Small commits, each one builds. End every commit with:

```text
Co-authored-by: Joe Fang <25814618+MinecraftFuns@users.noreply.github.com>
Co-Authored-By: Claude <noreply@anthropic.com>
```

No tool, session or tracking links in commit messages.
