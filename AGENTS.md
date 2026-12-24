# AGENTS.md

Eider = self-hosted DuckDuckGo Email Protection panel. Rust/Axum server, React/Vite frontend embedded via `rust-embed`, PostgreSQL 18+ only. Goal: keep user's alias list private from server that stores it.

## Writing

- README = front page for users and operators, short humanized prose: one sentence that defines app, pictures, first start, features, then what user cannot undo and limits. No implementation detail. This file: what next code change needs, caveman. `verify/README.md`: what proofs show and assume.
- `docs/` = for experienced operator or engineer, register of systems paper: exact terms, each mechanism with its cost and consequence, each number with its conditions, sentences that connect cause and effect. No hype, no history. Same section names in all four apps, in this order, where app has subject: Deployment model, Authentication, Authorization, Storage, Backup and recovery, Upgrades, Limits, Configuration.
- File names in `docs/` = one vocabulary for Lynx, Serval, Eider and Nuthatch. Lower case, hyphens, noun for subject, then variant: `operations.md` (deploy, access, recovery, configuration), `api.md` (endpoints), `performance.md` (design for speed), `measurement.md` (method), `benchmarks/<date>-<subject>.md` (one record), `screens-light.webp`, `screens-dark.webp` (README pictures). Title = app, then subject. New purpose = one new noun of same kind, added here in all four. Capitals only for names that tools look for: `README.md`, `AGENTS.md`, `LICENSE`.
- README pictures = two phone screens (390x660 at 2x) side by side, rounded, transparent around, WebP quality 80. Example data only, and names from outside services in their real shape. Shown screen changes = both pictures change, same PR.
- Text on screen, in CLI, log and errors = least that works. Three jobs only: name a thing, say what a choice costs before it is made, say how to recover from failure. None of them, or screen already says it = delete. Standard term; no hype, no homely words ("bound to its hostname", not "belongs to it forever"). Heading, label = noun. Button = verb. Labels of one set = one shape. Full sentence only for note, question, log line, server's error. Error on screen = cause alone, phrase of 24 characters: one line on phone. No status code, no exception name. Place says what failed, button says what to do next. One name per thing. Placeholder = name of value, never question or advice. Server "responds" and "returns"; whoever runs it = "server administrator". No dash, no "(s)", no "optional".
- Comment = reason code cannot show: outside behavior, order, hazard, stored format, unit, measured cost. Every reader pays for it, and it goes stale unseen: try better name first. Caveman, one line, about ten words. Never restates name, type or next line. No banners. Same for doc comments, unless tool prints them (clap help).
- Docs and comments state current truth only. No history: no "was", "previously", "reused", "no longer", no decision dates, no story of how code got here. Git keeps history.
- Line stays only while next change needs it. Settled or stale = delete. Change = edit line in place, never append correction.
- Setup = `docker-compose.yml` and `.env`, same shape in Lynx, Serval, Eider and Nuthatch. Compose file needs no edit for a setting: it sets `DATABASE_URL`, stops with a reason when required variable is missing, passes all of `.env`. README shows one finished `.env`: secret, address, sign-in, each group with one line of comment above, never beside: `docker run --env-file` takes that for value. No `.env.example`: second copy goes stale.
- New or changed environment variable: update `src/config.rs` and table in `docs/operations.md` together. Into README only if every deployment needs it.

## Principles

Ranked; earlier wins on conflict. Every rule below serves one.

1. Server never reads vault.
2. Stored data never breaks.
3. Server keeps no session or request state.
4. Authority lives in types.
5. Claims that matter are machine-checked.
6. Least code, least runtime.
7. UI calm, exact, consistent.

## 1. Server never reads vault

- Browser holds every key. PRF (salt SHA-256("eider prf v1")) → HKDF ("eider kek v1") → KEK. KEK wraps one random DEK per user (AES-KW). DEK seals rows: AES-256-GCM, random 96-bit IV, AAD = user id, plaintext padded to 256-byte buckets.
- Server never sees plaintext, PRF output, KEK or DEK. Build passkey JSON sent to server field by field.
- Identity lives inside plaintext (alias `Address`, account `Username`); no ids or versions outside ciphertext. Padding makes create, edit, status, sign-in rows same size.
- Passkeys only way in. No recovery code, no bypass.
- Stay unlocked (device switch, default on): unlock stores non-extractable CryptoKeys in IndexedDB (`kept`); page load reopens vault from them before first render. Delete on Lock, switch off, or 401 at reopen. Stored vault shows at once and syncs behind (`Vault.opened`, fails only on 401); nothing stored = `Vault.open` waits for first sync, else empty vault would lie. Opening sync = first in `flushing`: tab never runs two syncs at once.
- Device state plain: device protects it (disk encryption, screen lock). Encrypt only what server stores or relays. Persist only in IndexedDB and localStorage. Stay unlocked off = device keeps nothing readable: fold and Recent in memory (`volatile`), each open downloads vault. Lock and switch off (any tab, `watch`) delete stored fold and Recent (`Vault.forget`); outbox stays (sealed rows).
- Crypto split: browser and wire = standard primitives (WebCrypto, HPKE). Server-internal hash, MAC, KDF = BLAKE3; every server key via `blake3::derive_key` from `EIDER_SERVER_SECRET` (`keys.rs`).
- Relay: DuckDuckGo refuses browser calls, so server relays, keeps nothing. HPKE (RFC 9180) to server key seals access token, passphrase, and requested `active` (proxy cannot flip forwarding). Username, alias address, status answer travel clear. `seal::tests::opens_browser_envelope` pins envelope; change on purpose = regenerate from `frontend/src/lib/seal.ts`.
- DuckDuckGo calls always send real DuckDuckGo Android app User-Agent (`USER_AGENT` in `ddg.rs`). Never custom UA.
- Stand-ins for DuckDuckGo (tests, pictures, comments) answer as it does: private address = three English words, `amaze-gem-spider@duck.com`; personal = chosen name, `alice@duck.com`.

## 2. Stored data never breaks

- Live deployments exist. Never edit applied migration (checksum stops boot); schema change = new numbered migration. Every other persistent change keeps old data readable.
- Persistent formats: schema; `Patch` JSON and fold rules; padding, AAD; PRF salt, HKDF info, AES-KW; stored `Passkey` JSON (fixtures `src/db/fixtures/`); rpId; IndexedDB db `eider`, store `keys`, record `unlocked`.
- Device database `eider-vault-v2-<userId>` disposable, never migrated: `accounts`, `aliases` (one `Entry` per item: fields, set of its rows' IVs, `first` = server position of its first row; stores indexed by `first`, load reads index order, no sort), `meta` (head plus `SCHEMA`), `outbox`. Fold rebuilt from server when missing or built from other field set. Layout change = new database name (bump `v2`). Open runs `idb.tidy`: browser keeps one vault, every other Eider database deleted.
- Rows append-only. Triggers forbid UPDATE, DELETE, TRUNCATE on `items`; DELETE, TRUNCATE on `credentials`. Only exception: `users::purge` sets `eider.purge` = user id for its transaction; trigger then allows DELETE of that user's rows. Purge first locks `items`, `credentials` SHARE, so racing append or added passkey waits, then finds no passkey. Nothing else sets `eider.purge`.
- Save = append one `Patch`: `{"alias"|"account": id, "set": {changed fields}}`, changed fields only. Known account signed in again: send fresh credentials only (`signIn`).
- Fold (`fold`, `apply`, `view`) in server order: field takes newest value; alias `account`, `created` keep first. Item shows once complete (account: `token`; alias: `account`, `created`). Row accepted or skipped whole (`parsePatch`); unknown fields and kinds ignored.
- `Folded` keeps display lists (`Shelf`) in step with fold: k rows O(k); view O(pending) plus one copy of alias list; alias counts per account kept, not counted. Change replaces `Entry`, never edits it (only `ivs` grows in place); display object made once per entry, so unchanged item keeps its object and memo rows skip redraw. Item completing after later ones joined rebuilds shelf; pending save completing server item shows at its first row. `vault.test.ts` checks shelves against plain rebuild on random rows. `Vault` rebuilds view only when base, sent or outbox content changed.
- Fields never removed or retyped. Any new use of field must read every stored value right.
- Row applies once: item keeps IVs of its rows, repeated IV changes nothing (`apply`). Retries and replays change nothing.
- One user's rows commit in seq order: `items::append` draws seq under per-user `pg_advisory_xact_lock`, held to commit. Sync rests on it: no row lands behind cursor, so page needs no count. Every insert into `items` goes through `append`; seq sequence stays CACHE 1.
- Page = one statement: passkey check, cursor check, rows (`items::page`). `limit + 1` rows say `more`. Ends at `PAGE_ROWS` (1000) or once `PAGE_BYTES` (1 MiB) came before next row; first row always fits; cut row's ciphertext never read.
- Sync: page folded, then changed entries, cursor, count saved in one IndexedDB transaction, only if head tag unchanged (`Replica.commit`). Never split. Empty page with same cursor writes nothing. Failed commit: next sync reloads. Refused cursor (400 `cursor`: secret changed, or cursor's row gone after restore) = reset once (`CursorRejected`). Open O(items), sync O(new rows). View = fold of server rows, then sent, then outbox.
- `seq` stays server-side except inside signed cursor; client knows server order only as row position (head `count`, `Entry.first`). Restore step in `docs/operations.md` moves `seq` past old values, so no new row takes number a device saw; keep it valid.
- Input: take all that standard allows, and some drift: longer, padded, other case. Refuse only what no honest client sends, such as NUL, which PostgreSQL text cannot hold: 4xx, never 500, and honest requests pay nothing for check. Output: exactly as standard says.
- Length = one `len()` when value is saved, in server only. Bytes: name 256, line 1,024, note 16 KiB, link 64 KiB, text 8 MiB. Page allows a quarter in UTF-16 units (`kit/sizes.ts`) and says when text is longer, never `maxLength`: it cuts pasted text unseen. Columns = `text`, no length. What software makes (id, key, token) = its own format, no size here. Whole request = twice largest honest one, at least.

## 3. Server keeps no session or request state

- Ceremonies, sessions, cursors, invites = signed tokens (`token.rs`): base64url(json ‖ 16-byte keyed BLAKE3 MAC), one key per purpose, optional expiry.
- Session issued only right after passkey assertion, never refreshed; carries `iat`; cookie HttpOnly, SameSite=Strict, 30 days. Counts only while its user has active passkey: `Session` checks per request (`signed_in`); item routes take `SessionCookie` and their one statement checks (`items::page`, `items::append`), so page and save = one query each.
- Add or revoke passkey needs session younger than `FRESH_TTL` (2 min, `FreshSession`). Reauth = ordinary sign-in with expected `user_id`; mismatch rejected before cookie issued. Failed or cancelled reauth keeps current session. One active passkey always remains. Browser's prompt = `PROMPT` (5 min), ceremony token = `CEREMONY_TTL` (10 min): new passkey can take two prompts.
- Answer signs in once: passkey row keeps issue time of newest challenge it answered (`last_challenge`), `credentials::answer` takes only newer, in one UPDATE, after signature check. Same rule in Nuthatch.
- Registration ceremony carries `Enroll`: new user (invite) or added passkey. New passkey signs nothing, so ceremony token alone never suffices: added one needs session of same user at finish, and `credentials::insert` takes it only while user has active passkey, new user's only while there is none.
- Signature counters irrelevant (synced passkeys report 0). Never store, never check.
- No users table: user = `user_id` on credential rows. Each invite use mints new user; invite reusable until expiry.
- Admin CLI `eider users list|delete` needs only `DATABASE_URL`. Strip control characters from passkey names before printing.

## 4. Authority lives in types

- `UserId` built only in `auth`; vault queries take `UserId`. `SessionCookie` = cookie alone, unchecked: only for handlers whose statement requires active passkey. `Asserted` built only by `verify_login`/`verify_registration`; cookie only via `issue_session(&Asserted)`. No new constructors outside `auth`; test-only ones behind `integration` feature.
- Invalid states unrepresentable. `Address`, `Username` branded, built only via `address()`, `username()`. Username = `[a-z0-9_]` (DuckDuckGo extension's rule), alias local part = `[a-z0-9-]`; server checks same (`duck_local`).

## 5. Claims that matter are machine-checked

- Models in `verify/` mirror code: TLA+ (`Sync`, `Revoke`), ProVerif (`vault`, `auth`, `relay`). Change auth flow, relay sealing, revoke SQL, page query or sync: update model same commit, run `verify/run.sh`. Each model keeps broken variant that must fail. Model may accept more than code, never less.
- Time and input checks = small pure fn plus Kani harness plus `kani::cover!` (`fresh_at`, `expiry`, `live`, `split_tag`, `within_window`, `duck_local`).
- Sync tests (`frontend/src/lib/sync.test.ts`, `frontend/src/idb.test.ts`) mirror `Sync.tla`.
- Integration tests share one database, run in parallel. Test that locks whole table (purge, TRUNCATE), or keeps transaction open while running other statements: hold `TABLES` first, else waits on itself.
- Frontend tests: one file per module (`x.test.ts` beside `x.ts`). Test each behavior once, at lowest layer that has it. e2e (`e2e/passkey.mjs`) only for what needs real browser, server or passkey. Check that something does not happen = first wait for moment it would.

## 6. Least code, least runtime

- First check problem exists, then simplest design. Prefer deleting to adding. One implementation per concern. Abstraction only for second real use.
- Files small, single-purpose.
- Dependencies latest stable. Official actions pinned to `v{major}`.
- `frontend/src/lib/` = pure core: imports nothing outside itself (npm fine), `.ts` extensions, runs under `node --test`.
- Hot paths at their bound. Server: page O(limit + log rows), save O(log rows), one query each. Client: per update O(changed) beyond one copy of alias list; never O(aliases × anything). Search: lowercased haystack per alias object; query holding last one searches last hits only (`searcher`).
- Every query uses index: `credentials` PK `id` (unique across users, per WebAuthn), `credentials_user`, `items` PK (`user_id`, `seq`). New query: EXPLAIN on seeded data (20k users, 400k rows) must show index use; new index only if plan needs one.
- Allocator = mimalloc (`main.rs`), Microsoft's own Rust binding from its repo by release tag (crates.io `mimalloc` is third-party, lags). New release = bump tag. Default build: musl malloc holds one lock across threads. No `secure` feature: Rust is memory safe, allocator hardening buys little.
- Image = `scratch` plus static musl `/eider` plus CA bundle, one layer, uid 65532, read-only, no capabilities. Keep musl even though arm64 build is non-PIE (Rust aarch64 musl lacks static-pie). New runtime file only if binary cannot run without it.

## 7. UI calm, exact, consistent

Look:
- What server alone knows (passkeys) = kit `Source` + `useAnswer`; vault itself never goes there. Lock = `forgetAll`.
- Look and small controls = `frontend/src/kit/`, same files as in Lynx, Serval and Nuthatch. Read its `README.md` before any screen work. Change there = same change in all four. App's own CSS (`src/index.css`) stays tiny: new class only when kit has none. No Tailwind, no web font, no second icon set. Import through `#kit/` (`imports` in `package.json`).
- Tone of alias = its Site, else its address. Letter tile, no fetched site icon: fetch would tell third party what aliases exist.
- `src/face.tsx` and `icon/mark.svg` hold same shapes; test compares them. Icon regenerated = check `Face` too.
- Transient state never moves page. Save status in header: hidden until save takes over 1.5 s (`.slow`, CSS delay, no timers); failed save = "Not saved", tap retries.

Words:
- Vocabulary, never mix. Vault: create, unlock, lock (one Lock, also ends session). Duck account: sign in (adds new or refreshes known); named by address only, no rename; field `label` shown as "Notes" = user's own reminder (e.g. device), only on account page, never in place of address. Alias: "Create"; field `label` shown as "Site", beside "Notes". Passkey: add, rename, remove. Status words from `statusText` only.
- "You" for user. No jargon user did not type (PRF only as named cause). No contraction.
- Switch label = what Eider does; its consequence = `hint`, in tooltip and `aria-description`. Label, hint and error use same word ("web address").

Controls:
- One `main` button a screen. Rest under `Menu` (⋯), same items in row and on page (`useAlias`, `useAccount`).
- Tabs: words beside icon and name; icons at bottom of phone, `aria-label` stays.
- Field on page of one thing carries explicit `aria-label`: text of its `<label>` includes what user typed.

Behavior:
- Every alias and account has own page. Screens = `View` in trail in memory (`lib/trail.ts`, `useTrail`). Browser history holds position only: screen names alias, history outlives locked vault. Never put alias, account or search in URL or `history.state`.
- `go`, `amend` keep identity, so memo rows skip redraw.
- List order = server row order, same on every device, never clocks or names (`view`): accounts as they joined, aliases newest first, pending saves on top. Edits never move items.
- Picker only with more than one unarchived account; alias rows name account only with more than one account. Picker default: Settings pin, else account last used here (picked or used in Create), else first account.
- Archive hides, nothing more: no DuckDuckGo call, archived aliases still forward. Alias and account archive independently: archived account leaves picker and account list; its aliases stay as they are. Archived items = own screen behind last row of list (`Folder`). Search covers them. All accounts archived: Create says so, links to them.
- Recent (Create) = addresses made on this device, never vault order; rows show vault's current Site, archived drop out.
- Status tag = alias `active`, DuckDuckGo's last answer, static. Set only by Create (`true`), deactivate, reactivate. Menu offers neither when alias not on account.
- Confirm via `useConfirm`: one modal `<dialog>`; Escape, backdrop, Cancel = no. Asks before archiving ("Do not ask again" turns off switch `archive`), deactivating, removing passkey. Deactivate, remove: always ask, never skippable. Cannot be undone (remove) = `danger`: red action, focus starts on Cancel. Undo actions (unarchive, reactivate) never ask. No native `confirm()`.
- Opinionated behavior = per-device preference with control in Settings "This browser"; never synced, never vault data. `local.ts` keys: `stay`, `prompt`, `sites`, `archive` (on unless "off"); `returning` (prompt on load, not after Lock; dismissed prompt leaves button, no error); `account.<userId>` (last used here); `pin.<userId>` (fixed default; use then not remembered); `recent` (Recent list, `lib/recent.ts`: last 3 addresses made here, one user; open drops another user's).
- Free text capped (`MAX`, via `maxLength`): Site and account notes (`label`) 256, alias notes 4096. Server cap `MAX_CIPHERTEXT_LEN` 32 KiB fits largest row UI can make (every field at cap, every character escaped to 6 bytes); `vault.test.ts` pins it. Raise a cap = check that test.
- Fields on alias and account pages uncontrolled; synced value replaces shown one unless field has focus (`useSynced`).
- Site check (switch `sites`, default on): Site must be what browser accepts as host of `https://<site>/` (`webAddress`). Pasted link keeps host; stored as typed, lowercased, never parser's rewrite (no punycode). Only edits made on this device checked, on blur or Create, never while typing; synced values shown as is. Empty allowed. Off = free text, no cleanup.
- Write from alias: DuckDuckGo relay address `recipient_at_domain_alias@duck.com` (`replyAddress`) via `mailto()`. Mail must leave from account's forwarding inbox; say so.

## Commands

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration
cd frontend && npm ci && npm run verify          # lint, test, build
EIDER_URL=http://localhost:8080 EIDER_INVITE=$(eider invite) npm run e2e   # passkey flow, virtual authenticator
PROVERIF=... TLA2TOOLS=... verify/run.sh         # parts sync, revoke, proverif, kani; all by default
```

Cargo embeds `frontend/dist` as built: run `npm run build` first, else server serves placeholder. `npm run dev` proxies `/api` to `localhost:8080`. Integration tests need PostgreSQL 18+. UI change: look at it at 390 and 760 px, light and dark, before commit.

## Layout

| Path | Concern |
|---|---|
| `src/token.rs` | Every signed token |
| `src/keys.rs` | All server keys, derived from `EIDER_SERVER_SECRET` |
| `src/seal.rs` | HPKE open of sealed relay fields, sealed replies |
| `src/auth.rs` | Passkey ceremonies, session claims and freshness, cookie |
| `src/api/` | Routes: auth, vault sync, relay, embedded assets |
| `src/db/` | Queries |
| `src/ddg.rs` | DuckDuckGo API client |
| `migrations/` | Schema, run on boot under advisory lock |
| `frontend/src/lib/` | Pure core: crypto, sealing, vault model, sync, trail |
| `frontend/src/kit/` | Look shared with Lynx and Serval |
| `frontend/src/` | Runtime: API client, passkeys, relay, encrypted sync |
| `frontend/src/ui/` | Screens |
| `verify/` | Proofs; `run.sh` runs each part with its broken variants; CI runs parts in parallel |
| `frontend/icon/mark.svg` | Only icon source; `frontend/scripts/icons.sh` regenerates `public/` |

## Commits

Conventional Commits. Imperative, capitalized subject, 70 characters max. Body wrapped at 72, says why. See `git-commit` skill in [BTreeMap/SKILLs](https://github.com/BTreeMap/SKILLs) (not vendored: SHA-256 repo cannot hold SHA-1 submodule). Small commits, each one builds. End every commit with:

```text
Co-authored-by: Joe Fang <25814618+MinecraftFuns@users.noreply.github.com>
Co-Authored-By: Claude <noreply@anthropic.com>
```

No tool, session or tracking links in commit messages.
