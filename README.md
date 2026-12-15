<p align="center">
  <img src="brand/icon_512.png" width="104" alt="stremio-nuvio-sync">
</p>

<h1 align="center">stremio-nuvio-sync</h1>

<p align="center">One library, every account.</p>

Keep a Nuvio account and any number of Stremio accounts in step: one source,
many destinations. Add-ons, library, continue watching, watched history and
Nuvio lists, with control over every add-on. A small self-hosted service — Bun
and SQLite, no external database, a minimal black-and-white UI.

## What it does

- **One source, many targets** — pick a Stremio account or one Nuvio profile and
  replicate it to any number of accounts on either side.
- **Add-ons** — the list copied in order, individually excludable, with an
  optional mirror that removes everything else.
- **Library and history** — saved titles, continue watching and per-episode
  watched state move between the two apps.
- **Lists** — Nuvio collections copied to other Nuvio profiles.
- **Schedules and reports** — manual, every 5 minutes, hourly or daily; the last
  result for every target is in the UI.
- **Safe by default** — additive unless mirror is on, source accounts are never
  written, backups are one command, tokens are encrypted at rest.
- **PocketID SSO** — an optional lightweight oauth2-proxy gateway puts the UI
  behind your identity provider (see [docs/sso.md](docs/sso.md)).

## Screenshots

<p align="center">
  <img src="docs/screenshots/home-dark.png" width="820" alt="Accounts and syncs"><br><br>
  <img src="docs/screenshots/sync-dark.png" width="430" alt="Editing a sync">
</p>

## Get started

```bash
docker compose up -d --build
```

Open `http://localhost:8090`, connect an account, create a sync.

→ [Getting started](docs/getting-started.md)

## Documentation

- [Server guide](docs/server.md) — Docker, environment, data, updates, backups
- [Web guide](docs/web.md) — accounts, syncs, add-ons, mirror, Cinemeta
- [PocketID SSO](docs/sso.md) — one login in front of any proxied service
- [Troubleshooting](docs/troubleshooting.md)
- [Internal docs](docs/internal/architecture.md) — layout, providers, API, data;
  build and CI in [docs/internal/build.md](docs/internal/build.md)

## Status

v1.0.0. Stremio's API is undocumented and reached the way its own apps do;
Nuvio's is the Supabase backend its apps use. Run one instance per data
directory — Nuvio rotates refresh tokens on every use. Credentials are stored
encrypted (including the Nuvio password, used to sign in again if the refresh
token is revoked).
