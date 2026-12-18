# Eider

Unofficial, self-hosted, end-to-end encrypted DuckDuckGo Email Protection panel.

DuckDuckGo gives you private `@duck.com` addresses but no list of them. Eider keeps that list. It records every alias you generate, across all of your Duck accounts, and lets you create new ones from any browser without the DuckDuckGo extension. The list is encrypted in your browser under a key that only your passkeys can produce, so the server stores data it cannot read.

## Features

- A searchable record of every alias, with the site you used it for and your notes.
- Several Duck accounts in one place, added with the one-time passphrase DuckDuckGo emails you or with an access token.
- Passkey unlock, with no password and no recovery code.
- A status check that asks DuckDuckGo whether an alias is still active.
- A CSV export of every alias, so you keep your own copy if you lose every passkey.
- New mail from an alias: Eider builds the relay address DuckDuckGo needs and opens your mail app. Send it from the inbox your Duck account forwards to.
- One Docker image and PostgreSQL.

Eider never deactivates an alias. A mis-tap on a phone should not stop your mail; use the banner in a forwarded email to turn one off.

## Requirements

You need a passkey provider with WebAuthn PRF support, for example iCloud Keychain (iOS 18.4+, macOS 15+), Google Password Manager on Android, or Windows Hello on Windows 11 24H2/25H2 with the February 2026 update. Signing in by scanning a QR code with another device usually cannot unlock the vault, so use a passkey stored on the device in front of you.

Passkeys work only over HTTPS or on `localhost`.

## Quick start

```bash
export EIDER_SERVER_SECRET="$(openssl rand -base64 48)"
export EIDER_RP_ID=eider.example.com
export EIDER_ORIGIN=https://eider.example.com
docker compose up -d
docker compose run --rm eider invite
```

Open the site, choose **Use an invite** and paste the invite. Then add a second passkey under **Settings**: without one, losing your only passkey loses the list. Then sign in to a Duck account to start making aliases. When DuckDuckGo rejects an account's token later, sign in to it again the same way; Eider updates the account in place.

Choose `EIDER_RP_ID` once. Every passkey is bound to it, so changing it later locks every vault for good. `EIDER_ORIGIN` can change as long as its host stays within the relying party ID; setting the ID to a parent domain (`example.com`) leaves room to move between subdomains, but lets every subdomain of it use these passkeys.

Keep `EIDER_SERVER_SECRET` stable. Changing it signs everyone out, voids unused invites, gives the relay a new key and makes each device download the vault again on its next sync. The vault itself is unaffected.

## Backups

Back up the database. It holds every vault, as ciphertext, and every passkey's public key; the server secret is not needed to restore it. The server applies schema migrations itself on start.

After restoring a backup, run this once before starting the server:

```sql
SELECT setval(pg_get_serial_sequence('items', 'seq'), (SELECT coalesce(max(seq), 0) FROM items) + 4294967296);
```

Rows written after the backup are gone from the server but may still be on people's devices. Moving the row counter past every number used before keeps new rows from reusing those numbers, so each device sees that its copy differs and downloads the vault again. Passkeys added after the backup are gone too; their owners sign in with an older one.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL 18 or later connection string |
| `EIDER_SERVER_SECRET` | yes | Any string of 32 bytes or more; every server key is derived from it |
| `EIDER_RP_ID` | yes | Passkey relying party ID, e.g. `eider.example.com`. Permanent: see above |
| `EIDER_ORIGIN` | yes | Exact origin users load, e.g. `https://eider.example.com` |
| `EIDER_LISTEN_ADDR` | no | Default `0.0.0.0:8080` |
| `DATABASE_MAX_CONNECTIONS` | no | Default `8` |

An invite expires after 24 hours by default (`eider invite --hours N`) and can be used more than once until then.

## How it works

Our goal is to keep your alias list private from the server that stores it.

1. The browser holds the keys. Each passkey's WebAuthn PRF output derives a key that wraps one random vault key, and the vault key encrypts every row with AES-GCM. Rows are padded to 256-byte buckets, so creating an alias, editing a label and signing in to an account all look the same size.
2. The server stores ciphertext in two tables, `credentials` and `items`. Database triggers make both append-only, so an alias, once recorded, is never deleted. An alias is identified by its address and an account by its username, both inside the ciphertext, so the server sees only padded rows in insertion order. Each save appends one row holding only the fields it changes, and each field's newest value is its current one, so edits to different fields from two devices both survive. Sync pages through `items` with a signed cursor and checks the total count on the last page.
3. DuckDuckGo's API does not accept calls from browsers, so the server relays them. The browser seals access tokens and passphrases with HPKE (RFC 9180) to a key only the server process holds, so proxies in front of it see those as ciphertext; usernames, alias addresses and status answers travel in the clear. The relay keeps nothing after a request.

The server keeps no per-session state. Sessions, passkey ceremonies, invites and sync cursors are tokens signed with keys derived from `EIDER_SERVER_SECRET`.

## Security model

We assume the server is honest while it is not compromised, and that a CDN or proxy in front of it may log traffic. Under those assumptions:

| Event | What it exposes |
|---|---|
| Database or backup leak | Passkey public keys, wrapped keys and ciphertext; nothing usable |
| CDN or proxy logs | Duck usernames, alias addresses and status answers; sealed relay fields, ciphertext and session cookies |
| Stolen session cookie | Until the cookie expires (30 days): reading ciphertext, appending items and using the relay; no decryption. Within two minutes of issue, also adding a passkey, which can then sign in later and revoke yours |
| Live compromise of the server | Tokens in relay calls made during the compromise, and the ability to serve altered JavaScript |
| Leak of `EIDER_SERVER_SECRET` | Recorded relay traffic can be decrypted and sessions forged; the vault stays sealed |

Only your passkeys can open the vault. If you lose all of them, the list stored in Eider is gone, though the aliases keep forwarding mail at DuckDuckGo. Keep at least two passkeys, ideally with different providers. Every passkey unwraps the same vault key, so the vault is only as strong as the weakest provider holding one.

Adding or revoking a passkey requires a session issued in the last two minutes, similar to sudo mode on GitHub. A session is issued only right after a passkey check, so with an older session Eider first asks you to unlock again with one of your passkeys. If you cancel, you keep the session you had. The last active passkey cannot be revoked. Sessions have no server-side record, so ending one before it expires means rotating the secret.

The core of this model is checked by machine. ProVerif proves that the server learns neither the vault key nor anything that never leaves your browser, such as labels and notes, and cannot slip in items of its own. It also proves that only a signature from one of your passkeys for Eider's own domain yields a session or a new passkey, given a private connection. TLC checks that concurrent revokes always leave a passkey, and that sync across tabs ends with exactly the server's rows. Kani proves the server's time-window and input checks for every input. Values that pass through the relay, such as access tokens and alias addresses, are visible to the server and only as trustworthy as it is, and a malicious server can serve an older version of an item it once stored. [verify/README.md](verify/README.md) lists each property, what it assumes, and what is not covered.

DuckDuckGo's email API is unofficial and may change without notice.

## Development

```bash
# Backend
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration

# Frontend
cd frontend && npm ci && npm run verify
```

Cargo embeds `frontend/dist` as it finds it, so run `npm run build` in `frontend/` before building the server. `npm run dev` serves the frontend with `/api` proxied to `localhost:8080`.

## Credits

Inspired by [whatk233/ddg-email-panel](https://github.com/whatk233/ddg-email-panel). Not affiliated with DuckDuckGo. MIT licensed.
