# Verification

Eider's security rests on a few claims: the server cannot read what never leaves the browser or forge items, only your passkeys can get a session, and the vault on each device matches the server. This directory checks those claims by machine. ProVerif proves the protocols against an active attacker, TLC model-checks the concurrent parts, and Kani proves small Rust functions for every input. The browser has no comparable tools, so its side is covered by tests, which mirror the models where they can.

The ProVerif and TLA+ models are written by hand and change in the same commit as the code they mirror.

## What is proved

### Vault confidentiality and integrity

`proverif/vault.pv` treats the server as the attacker. It holds every passkey public key, wrapped key and stored row, chooses every challenge, and can send the browser any wrapped key and user id it likes at unlock. An item has two parts. The relay part (a Duck access token, an alias address, a status flag) passes through the server whenever the relay is used, and its value comes from the server's relay answers. The private part (label, notes, archive flag, creation time) never leaves the browser in the clear.

ProVerif proves that the vault key (DEK) and every private part stay secret, and that every item the browser accepts is one it sealed for that user id. Secret means that the server cannot derive a value, not that it cannot guess one: it relays the request that generates an alias, so it knows roughly when the alias was created. The browser also counts a row only where its IV first appears, so a row posted twice, whether by two tabs or by a server replaying it, changes nothing the second time. A user with two passkeys from different providers is modeled; giving the attacker one provider's PRF secret breaks all four properties, as expected, since every passkey unwraps the same DEK.

The relay part is neither secret from the server nor trustworthy if the server is malicious. A malicious server can, for example, answer a Duck sign-in with its own access token, so that aliases generated afterwards forward mail to it.

### Sessions and passkeys

`proverif/auth.pv` treats the internet as the attacker. It holds an invite, so it has accounts and passkeys of its own, and it runs a phishing site that gets the user's authenticator to sign challenges for another domain. It also reads the body of the user's sign-in request once the server has answered it, and of the request that adds a passkey, as the log of a proxy would show them. ProVerif proves five properties:

- every session from login/finish follows a signature by the user's authenticator over that same challenge, for Eider's domain;
- every session at all, including the one after adding a passkey, follows some such signature;
- every passkey added to the user's account follows such a signature;
- every passkey added to the user's account is one the user's authenticator created;
- the attacker never learns a session of the user.

Dropping the server's check of the relying-party ID breaks all five. Two other checks each have a broken variant too. If an answer could be used twice, a logged sign-in would give the attacker a session. If adding a passkey did not need the user's session when it finishes, the logged request would let the attacker add its own.

The model takes single use as given: at most one accepted answer per registered passkey and challenge. In the code that is one UPDATE, which accepts only a challenge issued after the last one the passkey answered. The integration test `an_answer_signs_in_once` sends the same answer four times at once. The model also takes as given that a signature counts only if it was made on Eider's origin with the user verified. webauthn-rs checks this, and `an_answer_needs_this_site_and_a_verified_user` tests it.

The model assumes that the attacker sees nothing else of the user's connection, above all not her cookie. A stolen session cookie younger than two minutes is enough to add the thief's own passkey, which can then sign in after the cookie expires and revoke the user's passkeys, locking her out of a vault it still cannot decrypt.

The code carries part of the argument in its types. `Asserted` can only be built by `verify_login` and `verify_registration`, and `issue_session` takes one. `UserId` can only be built inside `auth`, and every vault query takes one. These hold by convention more than by construction: the session key and the generic token signer are public, so other code in the crate could mint a session cookie without an `Asserted`. No code does. The freshness rule for passkey changes, a session issued at most two minutes ago, is the function `fresh_at`, which Kani proves exact for every pair of timestamps. It is checked when adding a passkey starts, not when it finishes, so a passkey can be added up to twelve minutes after the last sign-in.

The model accepts any session with a valid MAC. The code also requires the session's user to still have an active passkey, so a user deleted with `eider users delete` loses access at once. Adding a passkey checks the same when it finishes, so it cannot bring a deleted user back. Both checks only reject more, so the properties above still hold.

### Relay

`proverif/relay.pv` gives the attacker the whole network, Cloudflare included, with one exception: the browser seals to the server's real public key. The key comes from the same origin as the page, and an attacker that could change what the page loads could change the JavaScript as well. Under this attacker, the one-time passphrase, the access token and DuckDuckGo's answer stay secret; the server opens the browser's fields only for the path they were sealed for; and the browser accepts only the server's reply. With the server's HPKE key leaked, all six properties fail, which matches the statement in `docs/operations.md` that recorded calls can then be decrypted.

Only tokens and passphrases are sealed. Duck usernames, alias addresses and status answers travel in the clear by design, so anyone who reads the traffic sees them. The status endpoint, which turns an alias's forwarding on or off, is left out of the model; it seals the token together with the requested state, bound to its path like the endpoints that are modeled. The model also leaves out the timestamp, so replaying an envelope to the same endpoint is not excluded: the server accepts it until five minutes past its timestamp. The alias address is outside the envelope, so a proxy that replays a status request, with the cookie it saw, can give another alias of the same Duck account the state that was requested for the first.

### Passkey revocation

`tla/Revoke.tla` models the revoke statement with PostgreSQL semantics: a snapshot at statement start, row locks taken in id order, a recheck of each row after its lock, and registrations inserting rows at the same time, anywhere in id order. TLC checks five concurrent revokes and two registrations. At least one passkey always stays active until an operator deletes the user, and every revoke finishes. Without the row locks, two revokes can leave a user with none.

### Sync

`tla/Sync.tla` models the server's page query, the rows behind it, and two browser tabs sharing one IndexedDB replica. Inserts can roll back, and the database can go back to an older backup. Either tab can crash, or have a request or transaction fail, at any step. TLC checks that every successful sync leaves the tab's state folded from exactly the server's rows, in sequence order, and that the replica never folds a row twice.

Four mechanisms make that hold, and each has a broken variant that fails without it. A user's rows commit in sequence order, because append takes a per-user lock before it draws a sequence number and holds it until commit; without the lock, a row can commit behind a tab's cursor and the tab never fetches it (`SyncNoLock.cfg`). The page refuses a cursor whose row is gone, so after a restore the tab downloads the vault again instead of keeping rows the server lost (`SyncNoCursorCheck.cfg`). The client writes a page's fold and its cursor in one transaction; split in two, a reload between them folds a page twice (`SyncNonAtomic.cfg`). That transaction commits only if no other tab has written since; without the check, two tabs can fold the same page into the replica (`SyncNoCas.cfg`).

A page can also end early, as the byte budget makes it, and the server may refuse a tab's cursor at any fetch, as it does after `EIDER_SERVER_SECRET` changes; the tab then resets once. The model treats the writer of server rows as abstract. It does not cover how the browser posts its own edits, and it assumes seq values are never drawn twice.

The ordering itself rests on PostgreSQL, which no model checks. Integration tests do: `appends_show_in_seq_order` shows a plain insert landing behind a cursor where append cannot, and `concurrent_appends_leave_no_gaps` runs eight writers against a reader paging seven rows at a time. Without the lock, that reader misses rows on every run.

`frontend/src/lib/sync.test.ts` and `frontend/src/idb.test.ts` replay the model's scenarios against the real client, over an in-memory replica and over IndexedDB, with seeded random schedules of two tabs, reloads, rollbacks, restores and short pages.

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
- The browser, the JavaScript it runs and the authenticators are honest, and the device keeps browser storage private. With Stay unlocked on, the vault key and a readable copy of the list wait there between visits.
- PostgreSQL provides the statement snapshots and row locks the models assume, releases a transaction's advisory lock only once its commit is visible, and draws seq values in order (the sequence keeps CACHE 1). An IndexedDB transaction is atomic.
- The checkers report correctly: ProVerif, Kani, and TLC in the build named under Running.
- TLC checks small instances: two tabs and five rows for sync, five revokes and five passkeys for revocation. These sizes reach every failure the broken variants show, but they are not a proof for every size.

## Not covered

- A malicious server can feed wrong values into the relay part of new items, and it can withhold rows or reorder them, rolling any field of an alias or account back to a value it once stored. It cannot read private parts or forge items.
- A compromised server can serve altered JavaScript, which defeats every property above.
- Stolen session cookies, as described under sessions, and a sign-in request that reaches the attacker before it reaches the server.
- The request that creates a vault. An integration test checks that, once answered, it adds no other passkey to that vault. If the user is deleted within ten minutes of the prompt, the request works again and creates an empty vault with the same user id.
- A database restore that reuses seq values; the restore step in `docs/operations.md` prevents it. A restore also brings back when each passkey last answered, so an answer given after the backup can be accepted again within ten minutes of its prompt.
- `eider users delete`, which removes a user's passkeys and rows on purpose. Integration tests check that the user's sessions stop at once and that later appends, and passkeys added to that user after the delete, are refused. Requests racing the delete rely on the purge's table locks, which nothing checks by machine.
- Timing and other side channels, such as the size of a row and when it arrives.

## Running

```bash
PROVERIF=/path/to/proverif TLA2TOOLS=/path/to/tla2tools.jar verify/run.sh
```

The script needs ProVerif 2.05, tla2tools 1.8.0 in build 2026.12.24.201134 with Java, and Kani (`cargo install --locked kani-verifier && cargo kani setup`). It runs four parts, `sync`, `revoke`, `proverif` and `kani`; name some to run only those, as in `verify/run.sh sync revoke proverif`. Every TLA+ and ProVerif model also runs in a broken variant that must fail, so a model that silently stops proving anything fails the run. CI runs each part as its own job on every pull request and every push to main. It downloads that tla2tools build from a copy this project hosts and checks its SHA-256, because upstream replaces the file at its release address whenever its main branch changes.
