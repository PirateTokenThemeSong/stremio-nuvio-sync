# PocketID SSO

One lightweight **oauth2-proxy** container (no database, `static://202` upstream)
can gate any number of services. Nginx Proxy Manager asks it on every request
(`auth_request`), so the service itself needs no SSO support.

The pieces:

- oauth2-proxy attached to the external `proxy` network, no published ports;
- a PocketID OIDC client named `oauth2-proxy`, PKCE on, consent skipped;
- the NPM snippet in [`deploy/sso/npm-advanced.conf`](../deploy/sso/npm-advanced.conf).

## oauth2-proxy

```yaml
services:
  oauth2-proxy:
    image: quay.io/oauth2-proxy/oauth2-proxy:v7.12.0
    container_name: oauth2-proxy
    restart: unless-stopped
    networks: [proxy]
    environment:
      OAUTH2_PROXY_PROVIDER: oidc
      OAUTH2_PROXY_OIDC_ISSUER_URL: https://id.example.com
      OAUTH2_PROXY_CLIENT_ID: "<client id>"
      OAUTH2_PROXY_CLIENT_SECRET: "<client secret>"
      OAUTH2_PROXY_COOKIE_SECRET: "<32 random chars>"   # raw bytes, not base64
      OAUTH2_PROXY_COOKIE_SECURE: "true"
      OAUTH2_PROXY_EMAIL_DOMAINS: "*"
      OAUTH2_PROXY_UPSTREAM: static://202
      OAUTH2_PROXY_REVERSE_PROXY: "true"
      OAUTH2_PROXY_SET_XAUTHREQUEST: "true"
      OAUTH2_PROXY_SKIP_PROVIDER_BUTTON: "true"
      OAUTH2_PROXY_CODE_CHALLENGE_METHOD: S256
      OAUTH2_PROXY_SCOPE: "openid email profile"
      OAUTH2_PROXY_HTTP_ADDRESS: 0.0.0.0:4180

networks:
  proxy:
    external: true
```

PocketID client: type `standard`, PKCE enabled, consent skipped, callback URLs

```
https://*.srv.ltrx.lol/oauth2/callback
https://sync.srv.ltrx.lol/oauth2/callback
```

The wildcard covers every host on that domain, so one client and one proxy are
enough for all of them. For another domain add its callback first.

## Protect a host

The host must already exist in NPM with SSL. Then either paste
[`npm-advanced.conf`](../deploy/sso/npm-advanced.conf) into **Advanced**, or:

```bash
NPM_URL=http://localhost:81 NPM_EMAIL=... NPM_PASSWORD=... \
  bun deploy/sso/protect.ts other.srv.ltrx.lol
```

`--dry-run` checks first, `--force` replaces existing custom config.

Requests then go: NPM → oauth2-proxy (login) → PocketID → back to the same host
→ your service. `/oauth2/*` is exempt from the auth check, so the login endpoints
don't loop; authenticated requests reach the service with `X-Auth-Request-User`
and `X-Auth-Request-Email` headers.

Sessions are cookies on each host (7 days), so a new host costs one PocketID
click. If PocketID reports a user's email as unverified, oauth2-proxy refuses it
(`email in id_token isn't verified`); either verify the email in PocketID or set
`OAUTH2_PROXY_INSECURE_OIDC_ALLOW_UNVERIFIED_EMAIL=true`.

## Notes

- The gateway needs to reach the issuer at start; if PocketID is down it keeps
  retrying and starts when it can.
- Every PocketID user can log in; restrict the client to a group if needed.
- With the proxy in front, `APP_PASSWORD` can stay empty. Direct access to the
  app's port (LAN/Tailscale) bypasses SSO — firewall it to the proxy if that
  matters.
