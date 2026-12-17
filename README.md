# Eider

Unofficial, self-hosted, end-to-end encrypted DuckDuckGo Email Protection panel.

DuckDuckGo gives you private `@duck.com` addresses but no list of them. Eider remembers every alias you create, across all your Duck accounts, and lets you generate new ones from any browser, without the DuckDuckGo extension. Everything it stores is encrypted in your browser with a key that only your passkey can produce.

## Features

- **Every alias, remembered.** Each address you generate is recorded with the site you used it for and your notes, and stays searchable.
- **Several Duck accounts in one place.** Add accounts with the one-time passphrase DuckDuckGo emails you, or with an access token.
- **Unlock with a passkey.** No password. The passkey's PRF output derives the key that decrypts your vault; the server never sees it.
- **Check an alias.** Ask DuckDuckGo whether an address is active and which of your accounts owns it.
- **Write from a Duck address.** Compose builds the reply address DuckDuckGo uses to send mail from your alias.
- **Runs on your own server.** One Docker image and PostgreSQL.

Eider never deactivates aliases. A mis-tap on a phone should not stop your mail; use the banner in a forwarded email for that.

## How it works

Your browser holds the only copy of the vault key. The server stores ciphertext rows that it can neither read nor delete; a database leak exposes nothing usable.

DuckDuckGo's API does not allow browsers to call it directly, so the server relays those calls. Access tokens and passphrases travel sealed with HPKE to a key only the server process holds, so logs and proxies in front of it see ciphertext. The relay keeps nothing after a request.

Only your passkeys can open the vault, and there is no recovery code. Keep at least two, ideally with different providers (for example iCloud Keychain and Google Password Manager): if you lose every passkey, the aliases stored in Eider are gone. The aliases keep forwarding mail at DuckDuckGo either way.

## Requirements

A passkey provider with WebAuthn PRF support, for example iCloud Keychain (iOS 18.4+, macOS 15+), Google Password Manager on Android, or Windows Hello on Windows 11 24H2/25H2 with the February 2026 update. Sign-in by scanning a QR code with another device usually cannot unlock the vault; use a passkey stored on the device you are on.

The page must be served over HTTPS (or `localhost`) for passkeys to work.

## Quick start

```bash
export EIDER_SERVER_SECRET="$(openssl rand -base64 48)"
export EIDER_RP_ID=eider.example.com
export EIDER_ORIGIN=https://eider.example.com
docker compose up -d
docker compose run --rm eider invite
```

Open the site, choose **Use an invite** and paste the invite. Add a second passkey under **Settings**, then add a Duck account under **Accounts**.

Keep `EIDER_SERVER_SECRET` stable. Changing it signs everyone out and makes clients fetch a new relay key; the vault itself is unaffected.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL 18 or later connection string |
| `EIDER_SERVER_SECRET` | yes | Any string of 32 bytes or more; every server key is derived from it |
| `EIDER_RP_ID` | yes | Passkey relying party ID: the site's domain, e.g. `eider.example.com` |
| `EIDER_ORIGIN` | yes | Exact origin users load, e.g. `https://eider.example.com` |
| `EIDER_LISTEN_ADDR` | no | Default `0.0.0.0:8080` |
| `DATABASE_MAX_CONNECTIONS` | no | Default `8` |

Invites expire after 24 hours by default (`eider invite --hours N`) and can be used more than once until then.

## Security model

| Event | What it exposes |
|---|---|
| Database or backup leak | Passkey public keys, wrapped keys and ciphertext: nothing usable |
| Proxy or CDN logs | Sealed relay fields and ciphertext |
| Live compromise of the server | Tokens in relay calls made during the compromise, and the ability to serve altered JavaScript |
| Leak of `EIDER_SERVER_SECRET` | Recorded relay traffic can be decrypted and sessions forged; the vault stays sealed |

Sessions are signed cookies with no server-side record, so revoking one means rotating the secret. Each session records when it was issued, which is always right after a passkey check. Adding or revoking a passkey needs a session issued in the last two minutes; with an older one, Eider asks you to sign in with one of your passkeys again first. The last active passkey cannot be revoked. DuckDuckGo's email API is unofficial and may change without notice.

## Development

```bash
# Backend
cargo fmt --all -- --check
cargo clippy --all-features --all-targets -- -D warnings
DATABASE_URL=postgres://eider:eider@localhost:5432/eider cargo test --features integration

# Frontend
cd frontend && npm ci && npm run verify
```

`npm run dev` serves the frontend with `/api` proxied to `localhost:8080`.

## Credits

Inspired by [whatk233/ddg-email-panel](https://github.com/whatk233/ddg-email-panel). Not affiliated with DuckDuckGo. MIT licensed.
