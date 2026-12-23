<img src="frontend/public/favicon.svg" width="72" alt="">

# Eider

An unofficial, self-hosted panel for DuckDuckGo Email Protection. Make an alias for each site and find it again later. The server that stores your list cannot read it.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screens-dark.webp">
  <img src="docs/screens-light.webp" width="820" alt="Two screens of Eider: a list of sites, each with its own alias, and a new alias that was just made for a site">
</picture>
</p>

DuckDuckGo can give you a different `@duck.com` address, an alias, for every site you sign up to. A few months in, it is hard to say which alias went where. DuckDuckGo shows them in its own browser on phones and Macs, and elsewhere [suggests searching your inbox](https://duckduckgo.com/duckduckgo-help-pages/email-protection/duck-addresses/where-can-i-manage-my-private-duck-addresses). Eider makes them in any browser and remembers what each one is for.

## Features

- Make an alias in any browser, without DuckDuckGo's extension.
- Find it again by the site you gave it to, and keep notes with it.
- Turn an alias off at DuckDuckGo when it only brings spam, and on again if you change your mind.
- Write a new mail from an alias, in your own mail app.
- Keep several Duck accounts side by side.
- Unlock with a passkey. There is no password.
- Take your list with you as a CSV file.
- Run one 5 MB image and PostgreSQL. A fresh server uses about 10 MB of memory.

## Getting started

You need Docker, and a passkey provider that supports WebAuthn PRF: iCloud Keychain (iOS 18.4, macOS 15 or later), Google Password Manager, or Windows Hello (Windows 11 with the February 2026 update or later).

```bash
curl -O https://raw.githubusercontent.com/BTreeMap/Eider/main/docker-compose.yml
echo "EIDER_SERVER_SECRET=$(openssl rand -hex 32)" > .env
docker compose up -d
docker compose run --rm eider invite
```

Open `http://localhost:8080`, choose New vault and paste the invite. Then sign in to a Duck account.

Eider lists the aliases that you make in it. It cannot fetch the ones you made elsewhere.

## On your own domain

Put a reverse proxy or a tunnel with HTTPS in front of port 8080. Then complete `.env` and run `docker compose up -d` again.

```bash
# From the first start.
EIDER_SERVER_SECRET=<64 hex digits>

# Public address, and the domain that passkeys are bound to.
EIDER_ORIGIN=https://eider.example.com
EIDER_RP_ID=eider.example.com
```

- Choose `EIDER_RP_ID` once. If you change it, every vault stays locked for good. A vault you made on `localhost` does not come along.
- Add a second passkey under Settings, from another provider, and export the list now and then. If you lose all your passkeys, nobody can open the list. Your aliases keep forwarding mail either way.
- Keep the `.env` file. With another secret everyone is signed out, but no vault is lost.

The [operations guide](docs/operations.md) covers users, backups and every setting.

## What the server can see

Your browser encrypts the list with a key that only your passkeys can produce.

- A stolen database or backup shows how much each user has stored and what they named their passkeys, and nothing of their lists.
- Your browser cannot call DuckDuckGo directly, so the server passes these calls on. It sees the access token and the alias in a call while it passes it on, and does not store them.
- A CDN or proxy in front of Eider sees your Duck usernames and the aliases in these calls, but not the access tokens.
- Someone who takes over the running server could send your browser altered code, and read your list that way.

A device stays unlocked until you lock it, for 30 days at most, and anyone who can use that browser can open the list. On a shared computer, turn off Stay unlocked under Settings.

[verify/README.md](verify/README.md) lists what is proved about this by machine, and what each proof assumes.

## Contributing

[AGENTS.md](AGENTS.md) has the build commands and the rules every change follows.

Inspired by [whatk233/ddg-email-panel](https://github.com/whatk233/ddg-email-panel). Not affiliated with DuckDuckGo, whose email API is unofficial and may change without notice.

MIT licensed. Eider has three siblings: [Lynx](https://github.com/BTreeMap/Lynx) shortens links, [Serval](https://github.com/BTreeMap/Serval) serves text from stable URLs, and [Nuthatch](https://github.com/BTreeMap/Nuthatch) is a server for the Bitwarden apps.
