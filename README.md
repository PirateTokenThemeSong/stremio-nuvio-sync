<img src="public/icon.svg" width="56" height="56" alt="">

# Stremio Nuvio Sync

A small web service that keeps Stremio and Nuvio accounts in sync. Pick one source
account and any number of targets: add-ons, library, continue watching, watched
history (and Nuvio lists) are replicated to every target.

Black and white, no accounts of its own, no telemetry.

## Run

```bash
docker compose up -d --build
```

Open `http://localhost:8090`. Set `APP_PASSWORD` in the environment to lock the UI.
State lives in `./data` (SQLite + the key that encrypts stored tokens).

Or without Docker:

```bash
bun install
bun run start
```

## Use

1. **account** — connect a Stremio account (email + password, or an auth key) or a
   Nuvio account (email + password; pick which profiles to expose).
2. **sync** — choose the source, the targets, what to copy and how often.
3. **sync now** — or let the schedule do it.

Each card shows the last result and what was written on every target.

## What syncs

| | Stremio | Nuvio |
|---|---|---|
| add-ons | read/write | read/write (on/off state) |
| library | read/write | read/write |
| continue watching | read/write | read/write |
| watched history | read/write (episodes via Cinemeta) | read/write |
| lists | — | read/write |

Sync is additive by default: missing items are copied, existing ones are left alone.
**Mirror** removes library items, add-ons and lists that the source doesn't have
(watched history and continue watching are never deleted).

Untick any add-on in a sync's **add-ons to sync** list to never copy it; excluded
add-ons are also removed from the targets on the next run.

Stremio has no "disabled" add-on state: an add-on switched off on a Nuvio source is
simply not installed on a Stremio target. On a Nuvio target, switched-off add-ons are
never deleted by a sync. The source account is only ever read.

## Cinemeta

Every Stremio account has a **cinemeta** toggle. Turning it off keeps the add-on
installed (Stremio protects it) but edits its stored manifest: metadata, search and
the standard catalogs are removed, so another metadata add-on takes over. Turning it
back on restores the original manifest fetched from Cinemeta's own URL.

Stremio sometimes restores Cinemeta by itself after updates; the toggle shows the live
state, so just turn it off again.

## Backups

```bash
EMAIL=you@example.com PASSWORD=... bun scripts/backup.ts backups/pre-sync
```

Writes the raw rows each API returned (library, watched, continue watching, add-ons,
lists) for both apps and every Nuvio profile. Nothing is restored automatically.

## Profiles

A Nuvio profile can be set to show another profile's add-ons. Those profiles have no list
of their own: the service reads the main profile's add-ons and refuses to write add-ons to
them, so sync add-ons through the profile that owns them.

## SSO

`deploy/sso/` has a PocketID gateway: one lightweight oauth2-proxy container plus an
NPM `auth_request` snippet protects any proxied host. See `deploy/sso/README.md`.

## Notes

- Credentials are encrypted with AES-256-GCM; the key is `data/secret.key` (or
  `APP_SECRET`). Losing it means reconnecting the accounts.
- Nuvio refresh tokens rotate on every use; run **one** instance per data directory.
- Stremio's API is undocumented and the endpoints here are the ones its own apps use.
- Nuvio's backend can be pointed elsewhere with `NUVIO_API_URL` (self-hosted setups).
