# Verification

Eider's security rests on a few claims: the server cannot read or forge the vault, only your passkeys can get a session, and the vault on each device matches the server. This directory checks those claims by machine. ProVerif proves the protocols against an active attacker, TLC model-checks the concurrent parts, and Kani proves small Rust functions for every input. The browser has no comparable tools, so its side is covered by tests, which mirror the models where they can.

## What is proved

### Vault confidentiality and integrity

`proverif/vault.pv` treats the server as the attacker. It holds every passkey public key, wrapped key and stored row, chooses every challenge, and can send the browser any wrapped key it likes at unlock. Against this attacker, ProVerif proves that the vault key (DEK) and every item stay secret, and that every item the browser accepts was sealed by the browser. A user with two passkeys from different providers is modeled; giving the attacker one provider's PRF secret breaks all four properties, as expected, since every passkey unwraps the same DEK.

### Sessions and passkeys

`proverif/auth.pv` treats the internet as the attacker. It holds an invite, so it has accounts and passkeys of its own, and it runs a phishing site that gets the user's authenticator to sign challenges for another domain. ProVerif proves that a session for the user, and a new passkey on the user's account, each imply that the user's authenticator signed an Eider challenge. Dropping the server's check of the relying-party ID breaks both properties.

The code carries the same argument in its types. `Asserted` can only be built by `verify_login` and `verify_registration`, and `issue_session` takes one, so no path sets a cookie without a passkey assertion verified in that request. `UserId` can only be built inside `auth`, and every vault query takes one. The freshness rule for passkey changes, a session issued at most two minutes ago, is the function `fresh_at`, which Kani proves exact for every pair of timestamps.

### Relay

`proverif/relay.pv` gives the attacker the whole network, Cloudflare included. The one-time passphrase, the access token and DuckDuckGo's answer stay secret; the server opens only fields the browser sealed, for the path they were sealed for; and the browser accepts only the server's reply. With the server's HPKE key leaked, all six properties fail, which matches the README's statement that recorded relay traffic then opens.

### Passkey revocation

`tla/Revoke.tla` models the revoke statement with Postgres semantics: a snapshot at statement start, row locks taken in id order, a recheck of each row after its lock, and registrations inserting rows at the same time. TLC checks four concurrent revokes and one registration. At least one passkey always stays active, a revoke reports success only for a revoked passkey, and every revoke finishes. Without the row locks, two revokes can leave a user with none.

### Sync

`tla/Sync.tla` models the server's page query, rows that commit out of sequence order, and two browser tabs sharing one IndexedDB replica, either of which can crash at any step. TLC checks that every successful sync leaves the tab with exactly the server's rows in sequence order, and that the replica never holds a row twice.

The model found a bug in an earlier client, which saved a page's rows and its cursor in separate transactions. A reload between the two could duplicate a page; if a row also committed behind the cursor, the duplicate and the missing row cancelled out in the row count, and sync reported success with a wrong vault. A second failure came from two tabs appending the same page. The client now writes rows and cursor in one transaction that commits only if no other tab has written since. `SyncNonAtomic.cfg` and `SyncNoCas.cfg` reproduce the two failures.

`frontend/src/lib/sync.test.ts` and `frontend/src/idb.test.ts` replay the model's scenarios against the real client, over an in-memory replica and over IndexedDB, with seeded random schedules of two tabs, reloads and late commits.

### Small functions

Kani proves these server functions for every input within the stated bounds:

| Function | Property |
|---|---|
| `auth::fresh_at` | Fresh exactly when 0 ≤ now − iat ≤ two minutes; once stale, stale forever |
| `token::expiry`, `token::live` | A token is live exactly until issue time plus its lifetime, without overflow |
| `token::split_tag` | Body and tag partition the input (inputs up to 32 bytes) |
| `relay::within_window` | Accepts exactly \|now − ts\| ≤ five minutes |
| `relay::duck_local` | Accepted names contain only URL-unreserved bytes (inputs up to 8 bytes) |

## Assumptions

The proofs hold only as far as these assumptions do.

- The primitives behave as ideal: AES-GCM, AES-KW, HKDF-SHA256, X25519 within HPKE, keyed BLAKE3 and WebAuthn signatures. ProVerif treats them as black boxes.
- The libraries implement them correctly: webauthn-rs, hpke and blake3 on the server, WebCrypto and @hpke/core in the browser.
- The browser, the JavaScript it runs and the authenticators are honest.
- Postgres provides the statement snapshots and row locks that `Revoke.tla` and `Sync.tla` assume, and an IndexedDB transaction is atomic.
- TLC checks small instances: two tabs and four rows for sync, four revokes and four passkeys for revocation. These sizes cover the interleavings behind every bug we know of, but they are not a proof for every size.

## Not covered

A malicious server can withhold rows or serve an old row again, and so roll an alias or account back to a version it once stored. It cannot read or forge items. A compromised server can also serve altered JavaScript, which defeats every property above. Timing and other side channels are out of scope. The ProVerif and TLA+ models are written by hand from the code, so a change to the code can make a model stale; the type-level guarantees and the Kani proofs run on the code itself.

## Running

```bash
PROVERIF=/path/to/proverif TLA2TOOLS=/path/to/tla2tools.jar verify/run.sh
```

The script needs ProVerif 2.05, tla2tools 1.8.0 with Java, and Kani (`cargo install --locked kani-verifier && cargo kani setup`); set `SKIP_KANI=1` to skip Kani. Every TLA+ and ProVerif model also runs in a broken variant that must fail, so a model that silently stops proving anything fails the run. CI runs the same script on every push.
