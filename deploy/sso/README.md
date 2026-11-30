# PocketID SSO

One lightweight **oauth2-proxy** container (no database, `static://202` upstream) gates any
number of services. Nginx Proxy Manager asks it on every request (`auth_request`), so the
service itself doesn't need SSO support.

Running now:

- Stack `oauth2-proxy` on Komodo server `Local`, attached to the external `proxy` network.
- PocketID client `oauth2-proxy`, callback `https://*.srv.ltrx.lol/oauth2/callback`
  (plus the explicit `sync.srv.ltrx.lol` callback), PKCE on, consent skipped.
- NPM host `sync.srv.ltrx.lol` uses the snippet below.

## Protect another host

The host must already exist in NPM with SSL. Then either:

- NPM → Proxy Host → **Advanced** → paste `npm-advanced.conf`; or
- from this repo:

```bash
NPM_URL=http://localhost:81 NPM_EMAIL=you@example.com NPM_PASSWORD=... \
  bun deploy/sso/protect.ts other.srv.ltrx.lol
```

Re-run with `--dry-run` to check first, `--force` to replace existing custom config.
Requests then go: NPM → oauth2-proxy (login) → back to the same host → your service.

`/oauth2/*` is exempt from the auth check, so the login endpoints don't loop.

## Other domains

Add the callback URL to the PocketID client first:

```
https://*.example.com/oauth2/callback
```

Then use the same snippet. One oauth2-proxy and one PocketID client cover all hosts;
the session cookie is per host, and PocketID's own session makes subsequent logins one click.

Users: every PocketID user can log in. Restrict the client to a group in PocketID if needed.

If PocketID reports an email as unverified, oauth2-proxy refuses it (`email in id_token
isn't verified`). The deployed stack sets `OAUTH2_PROXY_INSECURE_OIDC_ALLOW_UNVERIFIED_EMAIL=true`
for that reason; otherwise verify the user's email in PocketID first.
