# Troubleshooting

## Nuvio answers 429

The backend rate limits. Wait a few minutes and run again; the client already
backs off and retries. Avoid scheduling many syncs that hit the same Nuvio
account at once.

## "this profile uses the main profile's add-ons"

The Nuvio profile is set to borrow add-ons. Add-ons are read from profile 1 and
never written to the borrowed profile; sync them through the profile that owns
them. Library, history and lists still sync for the borrowed profile.

## Add-ons look duplicated

Two entries with the same name can be different configurations: e.g. two
M3U/EPG playlists, or Nuvio's SelfStream and Stremio's SelfStream pointing at
different URLs. The sync compares manifest URLs, not names. Untick the ones you
don't want, or enable **mirror** so the destination ends up as the source's list.

A stale Stremio app can also show the previous list — close and reopen it.

## Movy/PlatCheck keep coming back

They are still in the source (Nuvio) or excluded only from a different sync.
Untick them in **add-ons to sync** for the sync that writes to that target; an
exclusion removes the add-on from targets on the next run.

## An add-on can't be removed

Stremio's protected add-ons (Cinemeta, Local Files) cannot be removed by design;
mirror keeps them and reports nothing. Cinemeta can be neutralised with the
**cinemeta** chip instead (see [web.md](web.md#accounts)).

## Sync reports skipped items

- *episode not on Cinemeta* — the episode isn't in Stremio's catalogue, so it
  can't be written to the bitfield.
- *unknown video length* — Nuvio progress needs a duration; the row is skipped.
- *no episode list on Cinemeta* — the series can't be mapped; left untouched.

## Nothing is written

Additive mode means an already-complete target reports `{}` — that's correct. If
a whole run is empty and you expected changes, check that the scope is enabled
and the source really has the item.

## Mirror deleted something

Mirror removes library titles, add-ons and lists the source doesn't have. It
does not touch watched history or continue watching. Restore from the JSON
backup taken with `scripts/backup.ts`; there is no undo button.

## Nuvio session stopped working

Refresh tokens rotate and only one instance may use a data directory. If a
second instance or a restored volume used the same session, the service signs
in again with the stored password on the next run. Accounts added before the
password was kept need to be reconnected once; Stremio auth keys don't expire
this way.

## Forgot the UI password

`APP_PASSWORD` is only an environment variable; change it in the stack and
redeploy. With SSO in front, remove it entirely (see [sso.md](sso.md)).

## SSO: 500 after the PocketID login

Check the oauth2-proxy log for `Error redeeming code`:

- `email in id_token … isn't verified` — verify the email in PocketID or set
  `OAUTH2_PROXY_INSECURE_OIDC_ALLOW_UNVERIFIED_EMAIL=true`.
- `connection refused` fetching `/.well-known/openid-configuration` — the proxy
  can't reach the issuer; it retries at start, check DNS/reachability.

## Port 8080 is taken

Something else (ownCloud, another dashboard) uses it. The service defaults to
**8090**; change `PORT` and the compose mapping together.
