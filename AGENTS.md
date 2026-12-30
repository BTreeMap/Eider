# AGENTS.md

Eider = self-hosted DuckDuckGo Email Protection panel. Rust/Axum server, React/Vite frontend embedded via `rust-embed`, PostgreSQL 18+ only. Goal: keep user's alias list private from server that stores it.

## How to use this file

- Principle = who relies on app, for what, and why they cannot guard it themselves. Ranked by how hard harm is to undo: earlier wins.
- Line under it = what principle already decided here, or fact code cannot show: outside behavior, hazard, measured cost. Line and principle disagree = principle holds, fix line.
- Case without line: ask principle's question, decide. Add line, with its reason, only if next change would decide wrong without it.
- Rule seems wrong for case: say so. Never work around it quietly.
- Fact changed = edit line in place. No history: git keeps it.
- Common principles hold same lines in Lynx, Serval, Eider and Nuthatch down to "Here". Change there = same change in all four.

## Principles

1. Server never reads vault. Alias list says where user has accounts. Server that cannot read it cannot leak it, whoever breaks in or asks. Ask: could server, its log or a dump of its database show this value in clear, and does any third party learn of it?
2. Stored vault keeps opening. Rows are sealed with keys that only user's passkeys give: nobody can repair or re-seal them later. Ask: does every row, passkey and device store that any earlier release made still open and mean same?
3. Only passkey makes session. Session reads vault rows, appends to them, adds passkeys. Ask: who vouches for this caller, and what does wrong one get?
4. Every claim is checked. Code changes and sentence stays: claim that nothing checks turns false unseen, and next change builds on it. Ask: what would show this false, and did I see it fail?
5. Request does only work its answer needs; no change makes any path slower. Cost is paid on every request, forever. Loss too small to notice is never found later, so only line that holds is none. Ask: what is least this answer needs? Is new path subset of old work, or where is measurement?
6. Nothing without need. Every line, dependency, setting and word is read, kept up and open to attack while it exists; second copy of a fact goes stale. Ask: does problem exist, is this simplest answer, where else is it said?
7. Interface is calm, exact, consistent. Person reads screen in middle of other work, often on phone: each word, movement and difference between apps costs attention, lost input costs work. Ask: does person need this to act now, and what of theirs is lost if it fails?

## 1. Server never reads vault

Keys stay in browser:
- Browser holds every key. PRF (salt SHA-256("eider prf v1")) to HKDF ("eider kek v1") gives KEK. KEK wraps one random DEK per user (AES-KW). DEK seals rows: AES-256-GCM, random 96-bit IV, AAD = user id, plaintext padded to 256-byte buckets.
- Server never sees plaintext, PRF output, KEK or DEK. Build passkey JSON sent to server field by field.
- No recovery code, no bypass: either would be second key.
- Crypto split: browser and wire = standard primitives (WebCrypto, HPKE). Server-internal hash, MAC, KDF = BLAKE3; every server key via `blake3::derive_key` from `EIDER_SERVER_SECRET` (`keys.rs`).

Row shows server its owner and its bucket, nothing else:
- Identity lives inside plaintext (alias `Address`, account `Username`); no ids or versions outside ciphertext. Padding makes create, edit, status, sign-in rows same size.

Server relays to DuckDuckGo and keeps nothing:
- DuckDuckGo refuses browser calls, so server relays. HPKE (RFC 9180) to server key seals access token, passphrase, and requested `active` (proxy cannot flip forwarding). Username, alias address, status answer travel clear. `seal::tests::opens_browser_envelope` pins envelope; change on purpose = regenerate from `frontend/src/lib/seal.ts`.
- DuckDuckGo calls always send real DuckDuckGo Android app User-Agent (`USER_AGENT` in `ddg.rs`). Never custom UA.

No third party, no place outside vault learns an alias:
- Tone of alias = its Site, else its address. Letter tile, no fetched site icon: fetch would tell third party what aliases exist.
- Screens = `View` in trail in memory (`lib/trail.ts`, `useTrail`). Browser history holds position only: screen names alias, history outlives locked vault. Never put alias, account or search in URL or `history.state`.

Device is user's own. Device protects what lies there (disk encryption, screen lock); encrypt only what server stores or relays.
- Persist only in IndexedDB and localStorage. Stay unlocked (device switch, default on): unlock stores non-extractable CryptoKeys in IndexedDB (`kept`); page load reopens vault from them before first render. Delete on Lock, switch off, or 401 at reopen.
- Stay unlocked off = device keeps nothing readable: fold and Recent in memory (`volatile`), each open downloads vault. Lock and switch off (any tab, `watch`) delete stored fold and Recent (`Vault.forget`); outbox stays (sealed rows). Unlock with switch off deletes what a tab left behind that closed in middle of it.
- Lock = this browser: every tab hears of it (`lockAll`). Screen goes first, so what is typed on it is saved as it goes; then `Vault.lock` waits for saves and sends them, 2 s at most; sign-out comes last. Sign-in in any tab waits for it (`alone`): all share one cookie, and late sign-out would delete new one.
- What stays after Lock names nothing: last used account and pin = place in join order, never name (`local.ts`).

## 2. Stored vault keeps opening

Live deployments exist.

Formats are permanent; add, never change:
- Never edit applied migration (checksum stops boot); schema change = new numbered migration. Every other persistent change keeps old data readable.
- Persistent formats: schema; `Patch` JSON and fold rules; padding, AAD; PRF salt, HKDF info, AES-KW; stored `Passkey` JSON (fixtures `src/db/fixtures/`); rpId; IndexedDB db `eider`, store `keys`, record `unlocked`.
- Fields never removed or retyped. Any new use of field must read every stored value right. Row accepted or skipped whole (`parsePatch`); unknown fields and kinds ignored, so older page reads newer rows.

Rows only grow, and database itself refuses loss:
- Triggers forbid UPDATE, DELETE, TRUNCATE on `items`; DELETE, TRUNCATE on `credentials`. Only exception: `users::purge` sets `eider.purge` = user id for its transaction; trigger then allows DELETE of that user's rows. Purge first locks `items`, `credentials` SHARE, so racing append or added passkey waits, then finds no passkey. Nothing else sets `eider.purge`.
- Save = append one `Patch`: `{"alias"|"account": id, "set": {changed fields}}`, changed fields only. Known account signed in again: send fresh credentials only (`signIn`).
- Fold (`fold`, `apply`, `view`) in server order: field takes newest value; alias `account`, `created` keep first. Item shows once complete (account: `token`; alias: `account`, `created`).
- Row applies once: item keeps IVs of its rows, repeated IV changes nothing (`apply`). Retries and replays change nothing.

Server order = only order, same on every device:
- One user's rows commit in seq order: `items::append` draws seq under per-user `pg_advisory_xact_lock`, held to commit. Sync rests on it: no row lands behind cursor, so page needs no count. Every insert into `items` goes through `append`; seq sequence stays CACHE 1.
- `seq` stays server-side except inside signed cursor; client knows server order only as row position (head `count`, `Entry.first`). Restore step in `docs/operations.md` moves `seq` past old values, so no new row takes number a device saw; keep it valid.

Device store = copy. Server rows = truth; copy may vanish any time and is rebuilt, never migrated:
- Device database `eider-vault-v2-<userId>`: `accounts`, `aliases` (one `Entry` per item: fields, set of its rows' IVs, `first` = server position of its first row; stores indexed by `first`, load reads index order, no sort), `meta` (head plus `SCHEMA`), `outbox`. Fold rebuilt from server when missing or built from other field set. Layout change = new database name (bump `v2`). Open runs `idb.tidy`: browser keeps one vault, every other Eider database deleted.
- Stored vault shows at once and syncs behind; nothing stored = `Vault.open` waits for first sync, else empty vault would lie. Opening sync = first in `flushing`: tab never runs two syncs at once.
- Other device may have changed anything: vault reads again when tab is looked at, network is back, or any request hears that session is over (`wake`). Server says 401 to vault itself = `Vault.over`: page locks, unsent rows wait for next unlock.
- Sync: page folded, then changed entries, cursor, count saved in one IndexedDB transaction, only if head tag unchanged (`Replica.commit`). Never split. Empty page with same cursor writes nothing. Failed commit: next sync reloads. Refused cursor (400 `cursor`: secret changed, or cursor's row gone after restore) = reset once (`CursorRejected`). View = fold of server rows, then sent, then outbox.

Client is someone else's software, value may be pasted from anywhere: honest one is never refused, never cut.
- Input: take all that standard allows, and some drift: longer, padded, other case. Refuse only what no honest client sends, such as NUL, which PostgreSQL text cannot hold: 4xx, never 500, and honest request pays nothing for check. Output: exactly as standard says.
- Length = one `len()` where value is saved, in server only. Bytes: name 256, line 1,024, note 16 KiB, link 64 KiB, text 8 MiB. Page allows a quarter in UTF-16 units (`SIZE` of `noiseless`) and says when text is longer; never `maxLength`, which cuts pasted text unseen. Columns = `text`, no length. What software makes (id, key, token) = its own format, no size here. Whole request = twice largest honest one, at least.
- Here: passkey name = name; Site and account notes (`label`) = line; alias notes = note (`overlong` in `lib/vault.ts`, before sealing). Server cap `MAX_CIPHERTEXT_LEN` 32 KiB fits largest row UI can make (every field at cap, every character escaped to 6 bytes); `vault.test.ts` pins it. Raise a size = check that test.

## 3. Only passkey makes session

Server keeps no session or request state: what is not kept cannot leak or go stale.
- Ceremonies, sessions, cursors, invites = signed tokens (`token.rs`): base64url(json ‖ 16-byte keyed BLAKE3 MAC), one key per purpose, optional expiry.
- No users table: user = `user_id` on credential rows. Each invite use mints new user; invite reusable until expiry.
- Session issued only right after passkey assertion, never refreshed; carries `iat`; cookie HttpOnly, SameSite=Strict, 30 days. Counts only while its user has active passkey. `SessionCookie` = not checked yet: handler's own statement finds nothing without active passkey, so one query; `unless_gone` then says why. `SignedIn` = checked with a query of its own, for relay, which has no statement.

Passkey proves presence once, and change of passkeys needs fresh proof:
- Answer signs in once: passkey row keeps issue time of newest challenge it answered (`last_challenge`), `credentials::answer` takes only newer, in one UPDATE, after signature check. Same rule in Nuthatch.
- Add or revoke passkey needs session younger than `FRESH_TTL` (2 min, `Session::is_fresh`). Reauth = ordinary sign-in with expected `user_id`; mismatch rejected before cookie issued. Failed or cancelled reauth keeps current session. One active passkey always remains. Browser's prompt = `PROMPT` (5 min), ceremony token = `CEREMONY_TTL` (10 min): new passkey can take two prompts.
- Registration ceremony carries `Enroll`: new user (invite) or added passkey. New passkey signs nothing, so ceremony token alone never suffices: added one needs session of same user at finish, and `credentials::insert` takes it only while user has active passkey, new user's only while there is none.
- Signature counters irrelevant (synced passkeys report 0). Never store, never check.

Only `auth` builds identity:
- `UserId` built only in `auth`; vault queries take `UserId`. `Asserted` built only by `verify_login`/`verify_registration`; cookie only via `issue_session(&Asserted)`. No new constructors outside `auth`; test-only ones behind `integration` feature.
- Admin CLI `eider users list|delete` needs only `DATABASE_URL`. Strip control characters from passkey names before printing.

## 4. Every claim is checked

- Strongest check that fits: type (runs every build), test (every push), proof or model where app has one, measurement (dated, with its conditions). Sentence in docs = weakest: nothing runs it.
- Type: wrong state cannot be written. Exclusive states = enum or `readonly` discriminated union, matched exhaustively. Outside value = parsed once at boundary, into type that only parser builds. Checker complains (borrow checker, `react-hooks`, `typescript-eslint`) = shape is wrong: change shape, never `.clone()`, `Arc`, `Box<dyn _>` or `eslint-disable` to quiet it.
- Failure = value (`Result`, `?`), never swallowed. Setting that does not parse stops start: default would claim that setting is in force.
- Changed behavior = test in same change, at lowest layer that has it. New assertion: put defect in, see it fail, then keep.
- Test waits for event, never for time. To show that something does not happen, first wait for moment it would. Flake = defect, in test or app: find cause, never retry or sleep longer.
- Docs and comments say what is true now: no "was", "previously", "no longer", no decision dates. They claim nothing beyond what ran or was proved. What script can compare with code, script compares.
- Done = every command under Commands passes.

Here:
- `docs/operations.md` names every setting and its default: unit test of `src/config.rs` sets each to its default, and to nothing, and expects no difference.
- Whoever made a change is no witness of it. `e2e/`: browsers use released binary, and judge (`e2e/judge.mjs`) hears every request, opens stored rows with key of their owner's passkey, holds pages and answers against docs, looks for secrets on the wire, and does all that again after restart. Rule in docs changes = rule in judge changes, from docs, never from code.
- Flows run in Chromium and Firefox as on a computer, and in WebKit as on an iPhone (`ENGINE=`). They differ in what nobody writes down: what is still stored when page goes, what is asked again by itself, what can be typed. Rule of page holds in all three. Test that has to tell them apart says why.
- Defect that a person can meet = flow in `e2e/`. Random use (`e2e/random.test.mjs`) finds what no flow thought of: it prints its seed, `SEED=` repeats its choices.
- `e2e/old/` = vault as release of 2026-12-28 stored it, with test keys: it must open for ever. New stored format = add one beside it, never regenerate.
- `tests/README.md` describes harnesses.
- Models in `verify/` mirror code: TLA+ (`Sync`, `Revoke`), ProVerif (`vault`, `auth`, `relay`). Change auth flow, relay sealing, revoke SQL, page query or sync: update model same commit, run `verify/run.sh`. Each model keeps broken variant that must fail. Model may accept more than code, never less. `verify/README.md`: what proofs show and assume.
- Time and input checks = small pure fn plus Kani harness plus `kani::cover!` (`fresh_at`, `expiry`, `live`, `split_tag`, `within_window`, `duck_local`).
- Sync tests (`frontend/src/lib/sync.test.ts`, `frontend/src/idb.test.ts`) mirror `Sync.tla`.
- `Address`, `Username` branded, built only via `address()`, `username()`. Username = `[a-z0-9_]` (DuckDuckGo extension's rule), alias local part = `[a-z0-9-]`; server checks same (`duck_local`).
- Stand-ins for DuckDuckGo (tests, pictures, comments) answer as it does: private address = three English words, `amaze-gem-spider@duck.com`; personal = chosen name, `alice@duck.com`.
- Integration tests share one database, run in parallel, need PostgreSQL 18+. Test that locks whole table (purge, TRUNCATE), or keeps transaction open while running other statements: hold `TABLES` first, else waits on itself.
- `frontend/src/lib/` = pure core: imports nothing outside itself (npm fine), `.ts` extensions, runs under `node --test`. One test file per module (`x.test.ts` beside `x.ts`).
- UI change: look at it at 390 and 760 px, light and dark, before commit.

## 5. Request does only needed work

- Bound first: name least work answer needs (its system calls, its one query, O of what changed), keep path there. Judge against that floor, not last release: creep hides in small steps.
- "No slower" = by construction (new path does subset of old system calls, database round trips, allocations, locks, shared writes) or by measurement: both builds, one machine, ABBA order, server CPU per request. Requests per second depend on client and neighbors. Commit body says which.
- What depends on stored value alone = computed once, at write or load.
- Allocator = Microsoft's `mimalloc` crate on every target: musl's malloc takes one lock for all threads. Default features: `secure` slows it to catch heap bugs that safe Rust already prevents. New version = benchmark before merge.

Here:
- Bounds. Server: page O(limit + log rows), save O(log rows), one query each. Client: open O(items), sync O(new rows), update O(changed) beyond one copy of alias list; never O(aliases × anything).
- Query = one round trip: pool tests connection only after a second of idleness (`db::connect`). `requests_ask_the_database_no_more_than_they_must` counts them for each request: more = decide, then change number there.
- Page = one statement: passkey check, cursor check, rows (`items::page`), and one row of answer, since each row costs sqlx about 5,000 instructions. `limit + 1` rows say `more`. Ends at `PAGE_ROWS` (1000) or once `PAGE_BYTES` (1 MiB) came before next row; first row always fits; cut row's ciphertext never read.
- Every query uses index: `credentials` PK `id` (unique across users, per WebAuthn), `credentials_user`, `items` PK (`user_id`, `seq`). New query: EXPLAIN on seeded data (20k users, 400k rows) must show index use; new index only if plan needs one.
- `Folded` keeps display lists (`Shelf`) in step with fold: k rows O(k); view O(pending) plus one copy of alias list; alias counts per account kept, not counted. Change replaces `Entry`, never edits it (only `ivs` grows in place); display object made once per entry, so unchanged item keeps its object and memo rows skip redraw. Item completing after later ones joined rebuilds shelf; pending save completing server item shows at its first row. `vault.test.ts` checks shelves against plain rebuild on random rows. `Vault` rebuilds view only when base, sent or outbox content changed.
- `go`, `amend` keep identity, so memo rows skip redraw.
- Search: lowercased haystack per alias object; query holding last one searches last hits only (`searcher`).
- mimalloc set in `main.rs`.

## 6. Nothing without need

- First check that problem exists, then simplest design. Prefer deleting to adding. One implementation per concern. Abstraction only for second real use. Files small, single-purpose.
- One fact, one place. So no `.env.example`. Copies that cannot be avoided are named under "Here" and change together.
- One maintainer, four apps: same problem = same solution, same name, same words; difference needs reason. Same outright: UI kit (npm package `noiseless`: change it in BTreeMap/ui, then raise it here), `frontend/icon/icons.sh`, names in `docs/`, shape of `docker-compose.yml` and `.env`, input sizes.
- Linux only: no code, CI job or binary for another system.
- Image = `scratch` and one static musl binary; runs as plain user, read-only, without capabilities. New runtime file only if binary cannot run without it. arm64 binary is non-PIE (Rust aarch64 musl has no static-pie): accepted.
- Dependencies latest stable, none unused, no unused feature, test-only crate under `[dev-dependencies]`. Official actions pinned to `v{major}`.
- Config = environment variables only. New or changed one: code that reads it and table in `docs/operations.md` together. Into README only if every deployment needs it.
- Comment = reason code cannot show: outside behavior, order, hazard, stored format, unit, measured cost. Try better name first. Caveman, one line, about ten words. Never restates name, type or next line. No banners. Doc comment same, unless tool prints it (clap help).

Here:
- Image holds `/eider` and CA bundle, one layer, uid 65532.
- Settings in `config.rs`, read through `Settings` (`settings.rs`), one method per kind; empty = unset.
- File that Lynx, Serval and Eider share says so in its first line: change it in all three.
- Copies that change together: Rust version in `rust-toolchain.toml`, `Cargo.toml` `rust-version`, `Dockerfile`; shapes in `src/emblem.tsx` and `icon/mark.svg` (test compares; icon regenerated = check `Emblem` too).

## 7. Interface is calm, exact, consistent

Who reads what:
- README = for users and operators, plain short prose: one sentence that defines app, pictures, first start, features, then what cannot be undone and limits. No implementation detail.
- `docs/` = for experienced operator or engineer, register of systems paper: exact terms, each mechanism with its cost and consequence, each number with its conditions. Sections, in this order where app has subject: Deployment model, Authentication, Authorization, Storage, Backup and recovery, Upgrades, Limits, Configuration.
- Names in `docs/`: lower case, hyphens, noun for subject, then variant. `operations.md`, `api.md`, `performance.md` (design for speed), `measurement.md` (method), `benchmarks/<date>-<subject>.md` (one record), `screens-light.webp`, `screens-dark.webp`. Title = app, then subject. New purpose = one new noun of same kind, in all four.
- README pictures = two phone screens (390x660 at 2x) side by side, rounded, transparent around, WebP quality 80. Example data only; names from outside services in their real shape. Shown screen changes = both pictures change, same PR.
- Setup = `docker-compose.yml` and `.env`. Compose file needs no edit for a setting: sets `DATABASE_URL`, stops with reason when required variable is missing, passes all of `.env`. README shows one finished `.env`; comment stands on line above value, never beside: `docker run --env-file` takes that for value.

Words:
- Text on screen, in CLI, log and error = least that works. Three jobs only: name a thing, say what a choice costs before it is made, say how to recover from failure. None of them, or screen already says it = delete.
- Standard term, one name per thing. No hype, no homely word ("bound to its hostname", not "belongs to it forever"). Heading, label = noun. Button = verb. Labels of one set = one shape. Placeholder = name of value. Server "responds" and "returns"; who runs it = "server administrator". No dash, no "(s)", no "optional".
- Full sentence only for note, question, log line, server's error. Error on screen = cause alone, one line on phone (design guide of `noiseless`, "Failing"), so server's message is written for user.

Behavior:
- Screen work: read `frontend/node_modules/noiseless/docs/design.md` first: look, waiting, failing. New class in app's own CSS only when `noiseless` has none. No Tailwind, no web font, no second icon set.
- What page waits for = `Source`, shown by `useAnswer`. No loading flag, no fetch in component.
- Nothing typed is lost; nothing on screen moves for passing state. Ask before what cannot be taken back, never before what undoes another action. Light and dark follow device.

Here, words:
- Vocabulary, never mix. Vault: create, unlock, lock (one Lock, also ends session). Duck account: sign in (adds new or refreshes known); named by address only, no rename; field `label` shown as "Notes" = user's own reminder (e.g. device), only on account page, never in place of address. Alias: "Create"; field `label` shown as "Site", beside "Notes". Passkey: add, rename, remove. Status words from `statusText` only.
- "You" for user. No jargon user did not type (PRF only as named cause). No contraction.
- Switch label = what Eider does; its consequence = `hint`, in tooltip and `aria-description`. Label, hint and error use same word ("web address").

Here, controls:
- One `main` button a screen. Rest under `Menu` (⋯), same items in row and on page (`useAlias`, `useAccount`).
- Tabs: words beside icon and name; icons at bottom of phone, `aria-label` stays.
- Field on page of one thing carries explicit `aria-label`: text of its `<label>` includes what user typed.
- Confirm via `useConfirm`: one modal `<dialog>`; Escape, backdrop, Cancel = no. Asks before archiving ("Do not ask again" turns off switch `archive`), deactivating, removing passkey. Deactivate, remove: never skippable. Cannot be undone (remove) = `danger`: red action, focus starts on Cancel. No native `confirm()`.

Here, behavior:
- What server alone knows (passkeys) = `Source`. Vault never goes there: it shows from device and syncs behind. Lock = `answers.forget`.
- Save status in header: hidden until save takes over 1.5 s (`.slow`, CSS delay, no timers); failed save = "Not saved", tap retries.
- Every alias and account has own page.
- List order = server row order, same on every device, never clocks or names (`view`): accounts as they joined, aliases newest first, pending saves on top. Edits never move items.
- Picker only with more than one unarchived account; alias rows name account only with more than one account. Picker default: Settings pin, else account last used here (picked or used in Create), else first account.
- Archive hides, nothing more: no DuckDuckGo call, archived aliases still forward. Alias and account archive independently: archived account leaves picker and account list; its aliases stay as they are. Archived items = own screen behind last row of list (`Folder`). Search covers them. All accounts archived: Create says so, links to them.
- Recent (Create) = addresses made on this device, never vault order; rows show vault's current Site, archived drop out.
- Status tag = alias `active`, DuckDuckGo's last answer, static. Set only by Create (`true`), deactivate, reactivate. Menu offers neither when alias not on account.
- Opinionated behavior = per-device preference with control in Settings "This browser"; never synced, never vault data. `local.ts` keys: `stay`, `prompt`, `sites`, `archive` (on unless "off"); `returning` (prompt on load, not after Lock; dismissed prompt leaves button, no error); `account.<userId>` (last used here), `pin.<userId>` (fixed default; use then not remembered), both as place in join order; `recent` (Recent list, `lib/recent.ts`: last 3 addresses made here, one user; open drops another user's).
- Fields on alias and account pages uncontrolled (`useField`). Typed value is saved when field, screen or tab is left. Synced value replaces shown one unless field has focus. Field that only had focus saves nothing: other device may have changed it.
- Key that calls to DuckDuckGo are sealed to: read when Site field gets focus, asked again after a failure (`relay.ts`), else one lost answer blocks every new alias.
- Site check (switch `sites`, default on): Site must be what browser accepts as host of `https://<site>/` (`webAddress`). Pasted link keeps host; stored as typed, lowercased, never parser's rewrite (no punycode). Only edits made on this device checked, on blur or Create, never while typing; synced values shown as is. Empty allowed. Off = free text, no cleanup.
- Write from alias: DuckDuckGo relay address `recipient_at_domain_alias@duck.com` (`replyAddress`) via `mailto()`. Mail must leave from account's forwarding inbox; say so.

## Commands

```bash
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration
cd frontend && npm ci && npm run verify          # lint, test, build
cargo build --release && (cd e2e && npm ci) && node --test 'e2e/*.test.mjs'  # people with browsers
PROVERIF=... TLA2TOOLS=... verify/run.sh         # parts sync, revoke, proverif, kani; all by default
```

Cargo embeds `frontend/dist` as built: run `npm run build` first, else server serves placeholder. `npm run dev` proxies `/api` to `localhost:8080`.

## Layout

| Path | Concern |
|---|---|
| `src/config.rs`, `src/settings.rs` | Every setting; how settings are read |
| `src/token.rs` | Every signed token |
| `src/keys.rs` | All server keys, derived from `EIDER_SERVER_SECRET` |
| `src/seal.rs` | HPKE open of sealed relay fields, sealed replies |
| `src/auth.rs` | Passkey ceremonies, session claims and freshness, cookie |
| `src/api/` | Routes: auth, vault sync, relay, embedded assets |
| `src/db/` | Queries |
| `src/ddg.rs` | DuckDuckGo API client |
| `migrations/` | Schema, run on boot under advisory lock |
| `frontend/src/lib/` | Pure core: crypto, sealing, vault model, sync, trail |
| `frontend/src/` | Runtime: API client, passkeys, relay, encrypted sync |
| `frontend/src/ui/` | Screens |
| `e2e/` | End-to-end tests: `world.mjs` (server, proxy, browsers), `duck.mjs` (DuckDuckGo), `passkeys.mjs` (a passkey provider), `judge.mjs`, `app.mjs` (what a person does on page), flows |
| `tests/` | Integration tests |
| `verify/` | Proofs; `run.sh` runs each part with its broken variants; CI runs parts in parallel |
| `frontend/icon/mark.svg` | Only icon source; `frontend/icon/icons.sh` regenerates `public/` |

## CI and releases

- Checks = `.github/workflows/checks.yml`, read rights only. Publishing waits for whole file: new check = job there, nowhere else.
- `ci.yml`, `update-container-image-tags.yml` = same in every project. Jobs that write come only from [BTreeMap/actions](https://github.com/BTreeMap/actions); its AGENTS.md has rules for rights and caches.
- Merge to `main` = version `x.y.z-date-commit`, published as pre-release once checks pass. x.y.z = `version` in `Cargo.toml`: change it, then `cargo check` for `Cargo.lock`. Never create release or Git tag by hand.
- Release = pre-release box cleared on Releases page. Image tags follow.
- Faster check still fails for every reason it failed before. Skipped, cached or narrowed so that it cannot = not a check.

## Commits

Conventional Commits. Imperative, capitalized subject, 70 characters max. Body wrapped at 72, says why. Small commits, each one builds. End every commit with:

```text
Co-authored-by: Joe Fang <25814618+MinecraftFuns@users.noreply.github.com>
Co-Authored-By: Claude <noreply@anthropic.com>
```

No tool, session or tracking links in commit messages.

Details: `git-commit` skill in [BTreeMap/SKILLs](https://github.com/BTreeMap/SKILLs) (not vendored: SHA-256 repo cannot hold SHA-1 submodule).
