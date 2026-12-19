# Eider

Unofficial, self-hosted, end-to-end encrypted DuckDuckGo Email Protection panel.

DuckDuckGo gives you private `@duck.com` addresses but no list of them. Eider keeps that list. It records every alias you generate, across all of your Duck accounts, and lets you create new ones from any browser without the DuckDuckGo extension. The list is encrypted in your browser under a key that only your passkeys can produce, so the server stores data it cannot read.

## Features

- A searchable record of every alias, with the site you used it for and your notes.
- Several Duck accounts in one place. Sign in with the one-time passphrase DuckDuckGo emails you or with an access token, and sign in the same way again when a token stops working.
- Passkey unlock, with no password and no recovery code. A device stays unlocked across reloads until you lock it, unless you turn that off.
- A status check that asks DuckDuckGo whether an alias is still active.
- Archive for aliases and Duck accounts you no longer use. They move below the list, stay searchable and keep forwarding mail.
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

1. Open the site, choose **Use an invite** and paste the invite.
2. Add a second passkey under **Settings**. If you lose your only passkey, you lose the list.
3. Sign in to a Duck account and start making aliases.

Choose `EIDER_RP_ID` once. Every passkey is bound to it, so changing it locks every vault for good. `EIDER_ORIGIN` may change within it. A parent domain such as `example.com` lets you move between subdomains, but also lets every subdomain use these passkeys.

Keep `EIDER_SERVER_SECRET` stable. Changing it leaves the vault intact, but signs everyone out, voids unused invites and makes each device download the vault again.

## Backups

Back up the database. It holds every vault, as ciphertext, and every passkey's public key; restoring it does not need the server secret. The server migrates the schema itself on start.

After restoring, run this once before starting the server:

```sql
SELECT setval(pg_get_serial_sequence('items', 'seq'), (SELECT coalesce(max(seq), 0) FROM items) + 4294967296);
```

It moves the row counter past every number used before, so a device that saw newer rows notices and downloads the vault again. Anything saved after the backup is lost from the list, though aliases created since still forward mail at DuckDuckGo. Passkeys added since are lost too; their owners sign in with an older one.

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

## Managing users

Eider has no usernames, so a user is an id with passkeys. To see who is on the server, with each user's passkey names, item count and storage:

```bash
docker compose exec eider /eider users list
```

To remove a user and everything stored for them:

```bash
docker compose exec eider /eider users delete <id>
```

Deleting is permanent and takes effect at once: the user's open sessions stop working, and their passkeys no longer unlock anything. Their aliases keep forwarding mail at DuckDuckGo. Both commands need only `DATABASE_URL`.

## How it works

The goal is to keep your alias list private from the server that stores it.

1. Keys stay in the browser. Each passkey's WebAuthn PRF output derives a key that wraps one random vault key, and the vault key encrypts everything you save with AES-GCM.
2. The server stores only ciphertext, in rows that database triggers keep from being changed or deleted. Each save appends one row with just the fields it changes, and each field takes its newest value, so edits to different fields from two devices both survive. Rows are padded to 256-byte buckets and name their alias or account only inside the ciphertext, so a new alias, a label edit and an account sign-in are the same size.
3. DuckDuckGo's API does not accept calls from browsers, so the server relays them. Access tokens and passphrases are sealed with HPKE (RFC 9180) to a key only the server process holds, so a CDN in front of it sees ciphertext; usernames, alias addresses and status answers pass in the clear. The relay keeps nothing.

The server keeps no per-session state: sessions, passkey ceremonies, invites and sync cursors are tokens signed with keys derived from `EIDER_SERVER_SECRET`.

## Security model

We assume the server is honest while it is not compromised, and that a CDN or proxy in front of it may log traffic. Under those assumptions:

| Event | What it exposes |
|---|---|
| Database or backup leak | Passkey public keys, wrapped keys and ciphertext; nothing usable |
| CDN or proxy logs | Duck usernames, alias addresses and status answers; sealed relay fields, ciphertext and session cookies |
| Stolen session cookie | Until the cookie expires (30 days): reading ciphertext, appending rows and using the relay; no decryption. Within two minutes of issue, also adding a passkey, which can then sign in later and revoke yours |
| Live compromise of the server | Tokens in relay calls made during the compromise, and the ability to serve altered JavaScript |
| Leak of `EIDER_SERVER_SECRET` | Recorded relay traffic can be decrypted and sessions forged; the vault stays sealed |

By default a device stays unlocked across reloads and restarts: the browser keeps the vault key in its own storage until you lock or the 30-day session ends. Anyone who can use that browser can open the vault in the meantime, so turn off Stay unlocked under Settings on a shared computer.

Only your passkeys can open the vault. If you lose all of them, the list stored in Eider is gone, though the aliases keep forwarding mail at DuckDuckGo. Keep at least two passkeys, ideally with different providers. Every passkey unwraps the same vault key, so the vault is only as strong as the weakest provider holding one.

Adding or revoking a passkey needs a session from the last two minutes, like sudo mode on GitHub. With an older session, Eider asks you to unlock with a passkey first; if you cancel, you keep your session. The last active passkey cannot be revoked. Sessions have no server-side record, so the only ways to end one early are to delete the user or rotate the secret.

Machine-checked proofs cover the core of this model:

- ProVerif proves that the server learns neither the vault key nor anything that never leaves your browser, such as labels and notes, and cannot slip in rows of its own. It also proves that only a signature from one of your passkeys for Eider's own domain yields a session or a new passkey, given a private connection.
- TLC checks, in small bounded models, that concurrent revokes always leave a passkey and that sync across tabs ends with exactly the server's rows.
- Kani proves the server's time-window and input checks for every input.

Values that pass through the relay, such as access tokens and alias addresses, are only as safe as the server. A malicious server can also withhold or reorder rows, rolling any field back to a value it once stored. [verify/README.md](verify/README.md) lists each property and what it assumes.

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
