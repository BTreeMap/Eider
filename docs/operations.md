# Eider operations

Eider is a single process with one HTTP listener (port 8080) on top of a PostgreSQL database. It stores each user's list of aliases as ciphertext that only their browsers can decrypt, and it relays calls to DuckDuckGo, whose API does not accept calls from browsers. The server keeps no session state: sessions, invites and page cursors are signed tokens.

This document covers deployment, users, the trust model, recovery and configuration. The [README](../README.md) covers the first start, and [verify/README.md](../verify/README.md) what is proved about the protocols.

## Deployment model

Eider does not terminate TLS, and browsers offer passkeys only over HTTPS or on `localhost`, so port 8080 needs a reverse proxy or a tunnel in front of it. The compose file publishes the port on `127.0.0.1` only, for a proxy on the same host.

`EIDER_ORIGIN` is the exact origin that users open, and `EIDER_RP_ID` is the WebAuthn relying party ID, the domain to which every passkey is bound. The latter is permanent: under another value, existing passkeys no longer work and every vault stays locked. A parent domain such as `example.com` allows a later move between its subdomains, but it also lets every subdomain request assertions from these passkeys.

An access proxy such as Cloudflare Access can stand in front as well. When its session ends while the page is open, the page asks for a reload, which brings back the proxy's sign-in.

The server relays 30 calls per minute to DuckDuckGo on average, in bursts of up to 30, counted over all users. Beyond that it answers 429.

A change to a vault is committed before its request is answered. On SIGTERM, which `docker stop` sends, or SIGINT, Eider gives open requests three seconds to finish.

The page's files are compressed when the image is built. A browser keeps those under `/assets/` for good, because their names contain a hash of their content.

The image contains one static binary and a CA bundle, and runs as uid 65532 with a read-only root filesystem and no capabilities. It is built for `linux/amd64` and `linux/arm64`.

## Users

A user is a random id with one or more passkeys, without a name or an email address. New users join with an invite:

```bash
docker compose run --rm eider invite              # valid for 24 hours
docker compose run --rm eider invite --hours 2
```

An invite is a signed token that the server does not store. It can therefore be used more than once until it expires, and each use creates a user. For the same reason it cannot be withdrawn, except by replacing `EIDER_SERVER_SECRET`, which also signs everyone out.

```bash
docker compose run --rm eider users list          # ids, passkey names, number of items, storage
docker compose run --rm eider users delete <id>
```

`users delete` removes the user's passkeys and list permanently and ends their sessions at once. The aliases themselves exist at DuckDuckGo and keep forwarding mail.

## Sessions

A session starts when a passkey signs in or is created, and lasts 30 days, however often it is used. Its cookie is `HttpOnly`, `SameSite=Strict` and, on an HTTPS origin, `Secure`. On each request the server also checks that the user still has an active passkey. Removing a passkey, or starting to add one, needs a session that is at most two minutes old.

The answer to a passkey prompt is accepted once, so a sign-in request that a proxy has logged opens no second session. For each passkey the server stores when the newest challenge it answered was issued, and accepts only a newer one. Of two open prompts for the same passkey, the older one is therefore refused after the newer one has been answered. If the server's clock ran ahead and is set back, a passkey used in between is refused until the clock has caught up.

The server keeps no list of sessions, so it cannot end a single one. Replacing `EIDER_SERVER_SECRET` ends all of them and leaves the vaults intact.

## Encryption

Each user has one random 256-bit data key, which the browser wraps with a key derived from the passkey's WebAuthn PRF output through HKDF-SHA256. Every change to the list becomes one row, which the browser pads to a multiple of 256 bytes and seals with AES-256-GCM under the data key, with the user's id as associated data. The server never receives the PRF output or either key.

All passkeys of a user unwrap the same data key, so the vault is only as safe as the weakest provider that has one of them. Removing a passkey makes the server refuse it but does not change the data key, so whoever has both that passkey and an old copy of the database can still decrypt the copy.

In calls to DuckDuckGo, the browser seals the access token, the one-time passphrase and the requested alias state to the server with HPKE (RFC 9180). The Duck username, the alias and DuckDuckGo's answer about its state are protected by TLS alone, so a proxy that terminates TLS sees them.

A passkey that is used through a QR code from another device usually returns no PRF output, and then cannot unlock a vault. Use a passkey that is stored on the device itself.

## Trust model

We assume that the server is honest unless compromised, and that a CDN or proxy in front of it may log traffic.

| Party | Capabilities |
|---|---|
| Holder of the database or a backup | Sees the number, order and approximate size of each user's changes, and the names and dates of their passkeys |
| CDN or proxy | Sees Duck usernames, aliases and their state. Does not see access tokens or passphrases |
| Attacker in control of the running server | Sees the access tokens in the calls it relays. Can serve altered JavaScript, which defeats the encryption, and can withhold or reorder stored rows, so that a field shows an older value |
| Holder of `EIDER_SERVER_SECRET` | Can decrypt recorded calls to DuckDuckGo and forge sessions. Cannot decrypt a vault |

With Stay unlocked on, which is the default, an unlocked device keeps a readable copy of the list in the browser until the user locks it or the session ends. With it off, nothing readable remains between visits. Lock applies to every tab of the browser. A change that has not reached the server by then stays in the browser, encrypted, and is sent after the next unlock.

## Backup and recovery

The database holds all state, and restoring it does not need the secret. The dump can run while Eider serves requests:

```bash
docker compose exec -T postgres pg_dump -U eider -Fc eider > eider.dump
```

To restore it:

```bash
docker compose stop eider
docker compose exec -T postgres pg_restore -U eider -d eider --clean --if-exists < eider.dump
docker compose exec -T postgres psql -U eider eider -c "SELECT setval(pg_get_serial_sequence('items', 'seq'), (SELECT coalesce(max(seq), 0) FROM items) + 4294967296);"
docker compose start eider
```

The third command is required for correct synchronization. Each device remembers the number of the last row it has read, and a restored database would assign numbers again that some devices have already seen, so that these devices miss the new rows. The command advances the sequence by 2^32, past every number in use before. A device that had read further than the backup then finds its position gone, and downloads the vault again.

Changes made after the backup are lost from the list, although aliases created since then keep forwarding mail. Passkeys added after the backup are lost as well, so their owners have to unlock with an earlier one.

## Upgrades

`docker compose pull` and `docker compose up -d` install the newest version of the main branch. To follow releases, or to stay on one version, set `EIDER_IMAGE_TAG` in `.env`:

| Tag | Image |
|---|---|
| `latest` | The newest version of the main branch (default) |
| `stable` | The highest release |
| `0.1` | The highest release of the 0.1 series |
| `0.1.0` | The newest release numbered 0.1.0 |
| `0.1.0-20261226-1a2b3c4` | Exactly this version |

The [releases page](https://github.com/BTreeMap/Eider/releases) lists every version. `docker compose exec eider /eider --version` prints the one in use.

Eider applies its schema migrations when it starts and records them in the database. An older image refuses to start on a database that a newer one has migrated, so take a backup before an upgrade: restoring it is the only way back.

## Limits

| Resource | Limit | Beyond it |
|---|---|---|
| Body of a request | 2 MiB | 413 |
| Body of a request that registers or signs in | 64 KiB | 413 |
| Name of a passkey | 256 bytes | 400 |
| One change to a vault, encrypted | 32 KiB | 400 |
| Time for a passkey prompt | 5 minutes in the browser, 10 minutes on the server | 400 |

The page allows less, counted in UTF-16 units: 64 for the name of a passkey, 256 for a site or the note of an account, and 4,096 for the note of an alias. The largest change that these allow fits in 32 KiB once it is encrypted.

## Configuration

The compose file sets `DATABASE_URL` and passes every other variable in `.env` to Eider. `docker compose up -d` applies a change. Without a value for `EIDER_ORIGIN` and `EIDER_RP_ID` it uses `http://localhost:8080` and `localhost`.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | PostgreSQL 18 or later |
| `EIDER_SERVER_SECRET` | required | At least 32 bytes. Root of every server key: sessions, invites, cursors and the relay |
| `EIDER_RP_ID` | required | WebAuthn relying party ID, such as `eider.example.com`. Permanent |
| `EIDER_ORIGIN` | required | Exact origin, such as `https://eider.example.com` |
| `EIDER_LISTEN_ADDR` | `[::]:8080` | Listen address. `[::]` is every interface, over IPv4 and IPv6 |
| `DATABASE_MAX_CONNECTIONS` | `8` | Size of the connection pool |
| `RUST_LOG` | `info,sqlx=warn` | Log filter |
