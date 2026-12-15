# Internal: architecture

## Shape

```
stremio-nuvio-sync/
  src/
    server.ts          Bun.serve routing, auth gate, validation, scheduler start
    config.ts          env, data dir, AES-GCM secrets, cookie HMAC, helpers
    db.ts              SQLite schema + migrations + queries
    model.ts           shared types (accounts, syncs, snapshots, plans)
    plan.ts            pure diff: what the target is missing
    sync.ts            run a sync (read source → per target read/plan/write)
    scheduler.ts       30 s tick, runs due syncs, never overlaps
    bitfield.ts        Stremio watched-episode bitfield (zlib + base64)
    cinemeta.ts        Cinemeta metadata cache (episode lists, names, posters)
    cinemeta-patch.ts  detect/edit/disable the stored Cinemeta manifest
    providers/
      stremio.ts       Stremio account API + read/write
      nuvio.ts         Nuvio (Supabase) auth/session + read/write
  public/              index.html, app.js, styles.css, fonts (DM Sans), favicon
  scripts/backup.ts    raw JSON backup of both apps + every Nuvio profile
  deploy/sso/          oauth2-proxy snippet + NPM helper (see docs/sso.md)
  test/                unit + end-to-end tests with fake backends
  docs/                user docs; docs/internal/ for this
```

## Flow

1. **Read** — the source account is read once per configured scope into a
   `Snapshot` (library, watched, progress, add-ons, collections).
2. **Plan** — for every target, its own snapshot is read and `planWrites`
   returns only the missing rows plus the desired add-on list. Source data wins;
   additive targets keep their extras, mirror targets lose them.
3. **Write** — provider-specific writes (Stremio `datastorePut`/`addonCollectionSet`,
   Nuvio RPCs), batched. A failure is recorded per target; other targets still
   run. Reports are stored with the sync.

Sources are never written. The one exception to "source wins" is a Nuvio
target's switched-off add-ons, which are kept as-is.

## Data model

```ts
Account  { id, credentialId, kind, label, email, profileIndex,
           profileName, usesPrimaryAddons }
SyncLink { id, sourceId, targetIds[], scopes[], addonExclude[],
           mirror, intervalMin, enabled, lastRunAt }
```

- `credentials` holds the encrypted secret (Stremio auth key, or Nuvio
  access/refresh/expiry/password) shared by all profiles of one account.
- `accounts` is one row per profile; Stremio uses `profile_index = 0`.
- `syncs` stores JSON columns for targets, scopes and excluded add-on URLs.
- `runs` keeps the last 30 reports per sync (JSON).

SQLite runs in WAL mode with foreign keys on; startup adds missing columns
(`uses_primary_addons`, `addon_exclude`).

## Providers

**Stremio** (`api.strem.io/api/*`, undocumented):

- `login`/`getUser`; auth key is the credential.
- `datastoreGet`/`datastorePut` on `libraryItem` — the same JSON its apps use.
- `addonCollectionGet`/`Set`; protected add-ons are re-added on write.
- Watched episodes live in `state.watched`, a bitfield ordered by Cinemeta's
  episode list and anchored to the last watched episode (`bitfield.ts`).
- There is no datastore delete: removing a title sets `removed: true`; a
  watched-only title is `removed` + `temp` with playback state.

**Nuvio** (`https://api.nuvio.tv`, Supabase):

- GoTrue password/refresh grants; refresh tokens rotate once, so a per-credential
  in-memory lock shares a single refresh between concurrent calls and the new
  token is written back encrypted. The per-credential session in `cache` is the
  single source of truth, so clients and profiles never send stale tokens; if a
  refresh is rejected (400/401/403 — token already used or revoked) the stored
  password is used for a fresh password grant.
- RPCs: `sync_pull_profiles`, `sync_pull_library`, `sync_pull_watched_items`,
  `sync_pull_watch_progress`, `sync_pull_collections`, and the matching
  `sync_push_*` / `sync_delete_library_items`.
- Add-ons are a table row per profile (`addons`, ordered by `sort_order`);
  `sync_push_addons` is a full replace.
- A profile with `uses_primary_addons` reads profile 1's add-ons and gets no
  add-on writes.

## HTTP API

All under `/api`, JSON; cookie auth when `APP_PASSWORD` is set.

```
GET    /state                         accounts, syncs, last runs
POST   /login | /logout               password session
GET    /health
POST   /accounts                      {kind,email,password|token,profileIndexes?}
PATCH  /accounts/:id                  label
DELETE /accounts/:id                  also prunes syncs
GET    /accounts/:id/addons           source add-on list for the picker
GET    /accounts/:id/cinemeta         live patch state
POST   /accounts/:id/cinemeta         {disabled:boolean}
POST   /syncs                         create
PATCH  /syncs/:id                     edit (including addonExclude)
DELETE /syncs/:id
POST   /syncs/:id/run                 synchronous run, returns the report
GET    /syncs/:id/runs
```

## Cinemeta patch

Cinemeta is protected and cannot be removed, but Stremio uses the manifest stored
in the add-on collection. Disabling rewrites that manifest: drop the `meta`
resource, `cinemeta.search`, the standard `top`/`year`/`imdbRating` catalogs and
`search` extras. Restoring fetches the original manifest from the transport URL.
Syncs reuse the stored descriptor, so they don't undo the patch.

## Tests

`bun test` — pure tests for planning, the watched bitfield and the Cinemeta
patch, plus an end-to-end test that runs the real providers against fake
Stremio/Nuvio/Cinemeta HTTP backends (library, watched, progress, add-ons,
mirror, exclusions, disabled add-ons, Cinemeta toggle).
