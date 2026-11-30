# Getting started

Two accounts, one web page. The service signs in to Stremio and Nuvio itself;
your browsers and players are untouched.

## 1. Run it

```bash
docker compose up -d --build
```

Open `http://localhost:8090`. State lives in `./data` (`sync.db` plus the key
that encrypts stored tokens). Set `APP_PASSWORD` in the environment to lock the
UI, or leave it empty and put it behind PocketID (see [sso.md](sso.md)).

Without Docker:

```bash
bun install
bun run start
```

→ More in the [server guide](server.md).

## 2. Connect an account

**account** → pick the app.

- **Stremio** — email and password, or paste an auth key (`use a token instead`).
- **Nuvio** — email and password. If the account has more than one profile, pick
  the profiles to expose; each becomes its own entry. A profile that borrows the
  main profile's add-ons is read from the main profile and add-ons are never
  written to it.

Labels are the email (Stremio) or the profile name (Nuvio).

## 3. Create a sync

**sync** → choose:

- **source** — the account (or profile) to copy.
- **targets** — any number of accounts; the source cannot be a target.
- **copy** — add-ons, library, continue watching, watched, lists.
- **add-ons to sync** — untick what must never reach the targets. Unticked
  add-ons are also removed from targets on the next run.
- **mirror** — remove what the source doesn't have (see [web.md](web.md)).
- **repeat** — manual, 5/15 minutes, hourly, 6-hourly or daily.

Save, then **sync now**. The card shows what was written to each target; click
the timestamp for the per-target report.

## 4. Back up first

Before letting it write to a real account:

```bash
EMAIL=you@example.com PASSWORD=... bun scripts/backup.ts backups/pre-sync
```

Raw rows for both apps and every Nuvio profile. See [server.md](server.md#backups).
