# Running Eider

Users, backups and settings, for whoever keeps an Eider server going. The [README](../README.md) covers the first start and what to set before you rely on it.

## Users

An invite works for 24 hours, and more than once: each use makes a new user. `invite --hours N` changes how long. Users have an id and passkeys, and no names.

```bash
docker compose run --rm eider invite
docker compose run --rm eider users list          # ids, passkey names, number of items, storage
docker compose run --rm eider users delete <id>
```

Deleting a user removes their passkeys and their list at once and for good. Their aliases keep forwarding mail at DuckDuckGo. Someone who still holds a valid invite can join again as a new user.

## Backups and upgrades

Everything is in the PostgreSQL database. The vaults in it are encrypted, and restoring it needs no secret. Back it up while the server runs:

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

Do not skip the third command. It gives new rows numbers that no device has seen yet. A device that knew more than the backup notices this and downloads its vault again. What changed after the backup is missing from the list, but aliases made since then still forward mail. Passkeys added since then are gone as well, so unlock with an older one.

To upgrade, run `docker compose pull` and `docker compose up -d`. Eider updates its tables when it starts.

## What each part can see

The browser encrypts the list. The server stores it and passes calls on to DuckDuckGo. We assume that the server is honest unless someone takes it over, and that a CDN or proxy in front of it may log traffic.

| Who | What they can see or do |
|---|---|
| Someone with the database or a backup | How much each user has stored, and the names and dates of their passkeys |
| A CDN or proxy | Duck usernames, aliases and DuckDuckGo's answers about them. Access tokens and passphrases are sealed to the server |
| Someone who takes over the running server | The access tokens in the calls it passes on. They could serve altered JavaScript, or hold back and reorder stored rows, so that a field shows an older value |
| Someone with `EIDER_SERVER_SECRET` | They could read recorded calls to DuckDuckGo and forge sessions. The vaults stay sealed |

An unlocked device keeps a readable copy of the list in the browser until you lock it or its 30-day session ends. With Stay unlocked turned off, it keeps nothing readable between visits.

Every passkey opens the same vault, so the vault is only as safe as the weakest provider that has one.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | PostgreSQL 18 or later |
| `EIDER_SERVER_SECRET` | required | At least 32 bytes. Every key of the server comes from it |
| `EIDER_RP_ID` | required | Domain of the passkeys, such as `eider.example.com`. Permanent |
| `EIDER_ORIGIN` | required | Exactly what people open, such as `https://eider.example.com` |
| `EIDER_LISTEN_ADDR` | `[::]:8080` | Where Eider listens. `[::]` is every interface, over IPv4 and IPv6 |
| `DATABASE_MAX_CONNECTIONS` | `8` | Connections to PostgreSQL |

A parent domain as `EIDER_RP_ID`, such as `example.com`, lets you move between subdomains later. It also lets every subdomain use these passkeys.

Signing in by scanning a QR code with another device usually cannot unlock the vault. Use a passkey that is stored on the device in front of you.
