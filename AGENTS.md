# AGENTS.md

## What this is

`stremio-nuvio-sync` — a self-hosted web service that keeps a Nuvio account and
any number of Stremio accounts in sync: add-ons, library, continue watching,
watched history and Nuvio lists. One source account, many targets. Bun +
SQLite, minimal black-and-white UI, optional PocketID SSO.

## Layout

- `src/providers/` — one module per app. Stremio uses its undocumented account
  API (`api.strem.io`), Nuvio its Supabase backend (`api.nuvio.tv`). Both expose
  `read*` / `write*` over the neutral snapshot model.
- `src/plan.ts` — pure diffing. Keep it free of I/O and network calls.
- `src/sync.ts` — orchestration; reads the source once, then per target reads,
  plans and writes.
- `src/bitfield.ts` — Stremio's watched-episode format. Port carefully; the
  anchor realigns bits when episode lists change.
- `src/cinemeta-patch.ts` — edits the stored Cinemeta manifest (protected add-on,
  can't be removed).
- `public/` — single-page UI, no build step. `public/app.js` is plain DOM.
- `scripts/backup.ts` — raw JSON backup of both apps and every Nuvio profile.
- `deploy/sso/` — oauth2-proxy/NPM gateway snippet and helper.
- `test/` — unit tests plus a fake-backend end-to-end test.

## Invariants

- **Source accounts are never written.** Reads only; the one exception is
  keeping a Nuvio target's switched-off add-ons when it *is* a target.
- Add-on collection APIs are **full replace** on both apps. Always send the
  complete desired list; plan against the target to avoid needless writes.
- Stremio has no disabled add-on state and no datastore delete: disabling is
  "not installed", removal is `removed: true`.
- Nuvio refresh tokens rotate once per use. One instance per data directory;
  share refreshes through the in-process lock.
- Credentials are encrypted with AES-256-GCM. Never log or commit secrets or
  `data/`.
- Add new user docs under `docs/`, internals under `docs/internal/`, and link
  them from the README.

## Commands

```bash
bun run dev        # watch server on :8090
bun test           # unit + fake-backend e2e
bunx tsc --noEmit
docker compose up -d --build
```

Backups: `EMAIL=... PASSWORD=... bun scripts/backup.ts backups/<name>`.

## Deploy

Image: `ghcr.io/piratetokenthemesong/stremio-nuvio-sync:latest` (multi-arch).
State on `/data`. Behind NPM, keep the app private and put PocketID in front
(`docs/sso.md`); if NPM is the only route, `APP_PASSWORD` can stay empty.
