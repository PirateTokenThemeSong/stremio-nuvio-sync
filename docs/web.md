# Web guide

<p align="center"><img src="screenshots/home-light.png" width="760" alt="Dashboard, light theme"></p>

Two blocks on one page: **accounts** and **syncs**.

## Accounts

- **Stremio** — email and password, or an auth key. One entry per account.
- **Nuvio** — email and password, then the profiles to expose (one entry each).
  A profile flagged *uses main add-ons* reads add-ons from profile 1 and is never
  written to for add-ons; sync add-ons through the profile that owns them.

A Stremio account also has a **cinemeta** chip. It reports the live state of the
Cinemeta manifest stored in the add-on collection:

- **cinemeta on** — the original manifest (metadata, search and catalogs).
- **cinemeta off** — the manifest is edited (no `meta` resource, no search or
  standard catalogs) so Stremio keeps the protected add-on installed but it
  serves nothing and another metadata add-on takes over.

Click to switch. Turning it back on re-fetches Cinemeta's original manifest.
Stremio sometimes restores it by itself; the chip shows the live state, so turn
it off again. An add-ons sync never undoes the patch.

Removing an account removes it from every sync; removing a source deletes that
sync.

## Syncs

A sync is **one source → many targets** plus what to copy.

| Scope | What moves |
| --- | --- |
| add-ons | the installed list, in order, enabled flags on Nuvio |
| library | saved titles |
| continue watching | playback position and duration |
| watched | movies and episodes (Stremio stores episodes as a bitfield ordered by Cinemeta) |
| lists | Nuvio collections, Nuvio → Nuvio only |

**Add-ons to sync** lists the source's add-ons with checkboxes. Unticked ones are
never copied **and are removed from targets** on the next run. Same-name entries
with different URLs are different configurations (e.g. two M3U playlists) and are
treated separately.

**Mirror** makes each target a copy of the source for the enabled scopes:

- library — target titles the source doesn't have are removed;
- add-ons — target add-ons the source doesn't have are removed;
- lists — the source's list replaces the target's.

Mirror never deletes watched history or continue-watching rows, and it can't
remove Stremio's protected add-ons (Cinemeta, Local Files).

Off, everything is additive: missing items are copied, extra target items stay.

Other rules that apply either way:

- A **disabled** add-on on a Nuvio source is installed enabled on Stremio (which
  has no off switch) when ticked in the add-ons list, and does not make repeated
  runs rewrite the list.
- A **disabled** add-on on a Nuvio target is never deleted.
- Progress is only rewritten when the position differs by more than two seconds.
- Nuvio progress rows without a duration are skipped (Nuvio would show 0%).

## Schedules and reports

`repeat` runs a sync in the background every 5 minutes, 15 minutes, hour,
6 hours or day; `manual` only runs on **sync now**. Each sync remembers its last
30 runs. The card shows the last result; click the timestamp to expand it:

```
Main · library +12 · progress +3 · add-ons +2 · 1 skipped
  Show S01E04: episode not on Cinemeta
```

Failures are per target — one bad account doesn't stop the others.
