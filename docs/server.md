# Server guide

One Bun process, one SQLite file, no external services.

## Docker

```bash
docker compose up -d --build
```

The compose file builds locally and uses `./data` for state. The published image
is `ghcr.io/piratetokenthemesong/stremio-nuvio-sync:latest` (multi-arch,
`linux/amd64` + `linux/arm64`) if you prefer to deploy from a registry.

| | |
| --- | --- |
| Port | `8090` |
| Volume | `/data` |
| Health | `GET /api/health` |

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8090` | HTTP port |
| `DATA_DIR` | `./data` | SQLite database and key file |
| `APP_PASSWORD` | empty | Password for the UI; empty disables it |
| `APP_SECRET` | generated | 32 chars; fixes the encryption key and cookie signature |
| `NUVIO_API_URL` | `https://api.nuvio.tv` | Nuvio backend (self-hosted installs) |
| `NUVIO_ANON_KEY` | built in | Nuvio's public client key |

Generate a fixed key with `openssl rand -hex 16` and keep it: losing it means
reconnecting every account.

## Data

```
data/
  sync.db       accounts, syncs, run history (SQLite WAL)
  secret.key    AES-256-GCM key for stored credentials and session cookies
```

Credentials are encrypted at rest. Nuvio refresh tokens rotate on every use, so
run **one instance per data directory** (and don't clone the volume while it is
running); two instances would knock each other's sessions out. If a refresh
token is rejected as already used, the service signs in again with the stored
Nuvio password and replaces the session. Stremio sessions are plain auth keys.

## Backups

```bash
EMAIL=you@example.com PASSWORD=... bun scripts/backup.ts backups/pre-sync
```

Writes `stremio.json` and one `nuvio-profile-<n>.json` per profile with the exact
rows the APIs returned — library, watched, continue watching, add-ons, lists —
plus counts and a `meta.json`. No credentials. The directory is gitignored;
restoring is a manual push of those rows, not a button.

To copy the whole service, stop it and copy `data/` (database + key together).

## Updates

```bash
docker compose pull && docker compose up -d
```

or with Komodo: `DeployStack` / `pull-stack`. SQLite migrations run on start;
downgrading across a schema change is not supported, so keep a `data/` copy
before upgrading.

## Reverse proxy and SSO

Behind NPM/nginx the app needs the usual `Host`, `X-Forwarded-Proto` and
`X-Forwarded-For` headers (NPM supplies them). For single sign-on put
oauth2-proxy in front and keep the app private — see [sso.md](sso.md). If the
service is only reachable through that proxy, `APP_PASSWORD` can stay empty;
otherwise set it.

## Resource use

One container, a few dozen MB of RAM, no build step at runtime. The work happens
on sync runs: reading both sides, then batching writes (500 library rows, 300
watched rows, 100 progress rows per call).
