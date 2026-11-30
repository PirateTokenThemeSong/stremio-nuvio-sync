# Internal: build and CI

## Local

```bash
bun install
bun run dev        # watch mode, http://localhost:8090
bun run start
bun test           # unit + end-to-end (fake backends, no network)
bunx tsc --noEmit
```

Tests never touch Stremio or Nuvio: `test/e2e.test.ts` replaces `fetch` with an
in-memory implementation of both APIs (plus Cinemeta manifests) and drives the
real provider and sync code.

Local state goes to `./data` (`DATA_DIR` to change it) and is gitignored.

## Docker

```bash
docker build -t stremio-nuvio-sync .
docker run -p 8090:8090 -v "$PWD/data:/data" stremio-nuvio-sync
```

The image is `oven/bun:1.3-alpine` with source only — no build step, no
`node_modules`. Data lives on `/data`; the healthcheck calls `/api/health` on
`127.0.0.1:8090`.

## CI

`.github/workflows/docker.yml` runs on push/PR to `main`:

1. **test** — `bun install`, `bun test`, `bunx tsc --noEmit`;
2. **image** — multi-arch (`linux/amd64`, `linux/arm64`) buildx, pushed to
   `ghcr.io/piratetokenthemesong/stremio-nuvio-sync` on non-PR runs.

Tags: `latest` on the default branch, branch name, semver on `v*` tags, and
`sha-<commit>`. The package is public; the revision label carries the commit.

## Fonts

DM Sans is self-hosted in `public/fonts/` (latin + latin-ext, weights 400/500/600,
OFL licence alongside). No external font CDN at runtime.

## Conventions

- No runtime dependencies; `typescript` and `@types/bun` are dev-only.
- Keep `src/plan.ts` pure so diffing stays unit-testable.
- Anything that writes to an account belongs behind `writeStremio` /
  `writeNuvio`; reads never mutate.
- New docs go in `docs/` (this directory for internals) and are linked from the
  README's Documentation section.
