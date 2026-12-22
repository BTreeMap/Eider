# Eider

An unofficial, self-hosted panel for DuckDuckGo Email Protection. Your alias list is encrypted in your browser, so the server stores data it cannot read.

DuckDuckGo gives you private `@duck.com` addresses but no list of them. A few months in, it is hard to say which address went to which site. Eider keeps that list for all of your Duck accounts and makes new aliases from any browser, without the DuckDuckGo extension.

## What you get

- Every alias in one searchable list, with the site you gave it to and your notes.
- Several Duck accounts side by side, each with notes of your own.
- Passkey unlock, with no password. A device stays unlocked until you lock it.
- Deactivate an alias at DuckDuckGo, and reactivate it later.
- Archive for aliases you no longer use: they leave the main list and keep forwarding mail. Archive an account to stop making new aliases from it.
- New mail from an alias, through your own mail app.
- A CSV export of the whole list.

## Before you start

You need a passkey provider that supports WebAuthn PRF, for example iCloud Keychain (iOS 18.4+, macOS 15+), Google Password Manager on Android, or Windows Hello on Windows 11 24H2/25H2 with the February 2026 update. Signing in by scanning a QR code with another device usually cannot unlock the vault, so use a passkey stored on the device in front of you.

To host Eider you need Docker and HTTPS. Passkeys work only over HTTPS or on `localhost`.

## Run it

```bash
export EIDER_SERVER_SECRET="$(openssl rand -base64 48)"
export EIDER_RP_ID=eider.example.com
export EIDER_ORIGIN=https://eider.example.com
docker compose up -d
docker compose run --rm eider invite
```

Open the site, choose "Use an invite" and paste the invite. Add a second passkey under Settings before anything else: if you lose your only one, you lose the list. Then sign in to a Duck account.

Choose `EIDER_RP_ID` once. Every passkey is bound to it, so changing it locks every vault for good. A parent domain such as `example.com` lets you move between subdomains later, but it also lets every subdomain use these passkeys.

Keep `EIDER_SERVER_SECRET` stable. Changing it leaves the vaults intact, but signs everyone out and voids unused invites.

To upgrade, pull the new image and restart. The server migrates the database itself.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL 18 or later |
| `EIDER_SERVER_SECRET` | yes | 32 bytes or more; every server key comes from it |
| `EIDER_RP_ID` | yes | Passkey domain, e.g. `eider.example.com`. Permanent |
| `EIDER_ORIGIN` | yes | Exact origin users load, e.g. `https://eider.example.com` |
| `EIDER_LISTEN_ADDR` | no | Default `[::]:8080`: every interface, over IPv4 and IPv6 |
| `DATABASE_MAX_CONNECTIONS` | no | Default `8` |

## Users

An invite works for 24 hours (`invite --hours N` to change that) and can be used more than once; each use creates a new user. Users have ids and passkeys, no names.

```bash
docker compose run --rm eider users list          # ids, passkey names, item count, storage
docker compose run --rm eider users delete <id>
```

Deleting is permanent and immediate. It removes the user's passkeys and stored list and ends their sessions. Their aliases keep forwarding at DuckDuckGo. Deleting doesn't void invites, so someone holding one that hasn't expired can join again as a new user.

## Backups

Back up the database. It holds every vault, encrypted, and a restore needs no secret. After restoring, run this once before you start the server:

```sql
SELECT setval(pg_get_serial_sequence('items', 'seq'), (SELECT coalesce(max(seq), 0) FROM items) + 4294967296);
```

It moves the row counter past every number used before, so no new row takes a number a device has already seen. Devices that saw rows the backup lacks notice and download the vault again. Changes made after the backup are lost from the list, but aliases created since then still forward mail. Passkeys added since then are gone too, so their owners unlock with an older one.

## What the server can see

Your browser encrypts the list with a key that only your passkeys can produce. The server stores the ciphertext and relays calls to DuckDuckGo, whose API does not accept calls from browsers. We assume the server is honest unless compromised, and that a CDN or proxy in front of it may log traffic.

- A leaked database or backup exposes nothing readable.
- A CDN or proxy sees Duck usernames, alias addresses and DuckDuckGo's status answers. Access tokens and passphrases are sealed to the server.
- A server compromised while running sees the access tokens in the calls it relays and could serve altered JavaScript. It could also hold back or reorder stored rows, rolling a field back to an older value.
- If `EIDER_SERVER_SECRET` leaks, recorded relay traffic can be decrypted and sessions forged. The vaults stay sealed.

A device stays unlocked across reloads and restarts until you lock it or its 30-day session ends, and keeps a readable copy of your list in the browser. Anyone who can use that browser can open the vault in the meantime. On a shared computer, turn off Stay unlocked under Settings: the device then keeps nothing readable between visits. Locking deletes the device's copy.

If you lose every passkey, the list is gone, though the aliases keep forwarding. Keep two passkeys with different providers and export a copy now and then. Every passkey opens the same vault, so the vault is only as safe as the weakest provider that holds one.

[verify/README.md](verify/README.md) lists the machine-checked proofs behind these claims and what each one assumes. DuckDuckGo's email API is unofficial and may change without notice.

## Contributing

Build commands, code layout and the rules every change follows are in [AGENTS.md](AGENTS.md).

Inspired by [whatk233/ddg-email-panel](https://github.com/whatk233/ddg-email-panel). Not affiliated with DuckDuckGo. MIT licensed.
