import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

// Point the service at a throwaway data directory before anything reads the config.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'sns-e2e-'));

const { orderVideoIds, WatchedBitField } = await import('../src/bitfield.ts');
const { encrypt } = await import('../src/config.ts');
const { createAccount, createSync, updateCredentialSecret, upsertCredential } = await import('../src/db.ts');
const { forgetNuvioSession } = await import('../src/providers/nuvio.ts');
const { runSync } = await import('../src/sync.ts');
const { readCinemetaState, setCinemetaDisabled } = await import('../src/providers/stremio.ts');
const { isCinemetaDisabled } = await import('../src/cinemeta-patch.ts');

const realFetch = globalThis.fetch;

const meta = {
  series: {
    id: 'tt1',
    type: 'series',
    name: 'Show',
    poster: 'https://img/show.jpg',
    videos: [
      { id: 'tt1:1:1', season: 1, episode: 1, released: '2020-01-01T00:00:00.000Z' },
      { id: 'tt1:1:2', season: 1, episode: 2, released: '2020-01-08T00:00:00.000Z' },
    ],
  },
  movie: { id: 'tt2', type: 'movie', name: 'Movie', poster: 'https://img/movie.jpg', videos: [] },
};

const cinemetaManifest = {
  id: 'com.linvo.cinemeta',
  name: 'Cinemeta',
  version: '3.0.14',
  resources: ['catalog', 'meta', 'addon_catalog'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [
    { type: 'movie', id: 'top', extra: [{ name: 'genre' }, { name: 'search' }, { name: 'skip' }] },
    { type: 'movie', id: 'year', extra: [{ name: 'genre', isRequired: true }] },
    { type: 'series', id: 'cinemeta.search' },
    { type: 'series', id: 'last-videos', extra: [{ name: 'lastVideosIds', isRequired: true }] },
  ],
};

const order = orderVideoIds(meta.series.videos);
const watched = WatchedBitField.empty(order);
watched.setVideo('tt1:1:2', true);

const stremio = {
  email: 'me@example.com',
  password: 'pw',
  authKey: 'sk-1',
  userId: 'su-1',
  library: [
    {
      _id: 'tt1',
      name: 'Show',
      type: 'series',
      poster: 'https://img/show.jpg',
      posterShape: 'poster',
      removed: false,
      temp: false,
      _ctime: '2024-01-01T00:00:00.000Z',
      _mtime: '2024-02-01T00:00:00.000Z',
      state: {
        lastWatched: '2024-02-01T00:00:00.000Z',
        timeWatched: 60_000,
        timeOffset: 60_000,
        overallTimeWatched: 60_000,
        timesWatched: 1,
        flaggedWatched: 0,
        duration: 3_000_000,
        video_id: 'tt1:1:2',
        watched: watched.toString(),
        noNotif: false,
      },
    },
    {
      _id: 'tt2',
      name: 'Movie',
      type: 'movie',
      poster: 'https://img/movie.jpg',
      posterShape: 'poster',
      removed: false,
      temp: false,
      _ctime: '2024-01-02T00:00:00.000Z',
      _mtime: '2024-01-02T00:00:00.000Z',
      state: {
        lastWatched: '2024-01-02T00:00:00.000Z',
        timeWatched: 0,
        timeOffset: 0,
        overallTimeWatched: 0,
        timesWatched: 1,
        flaggedWatched: 1,
        duration: 0,
        video_id: null,
        watched: null,
        noNotif: false,
      },
    },
  ] as Record<string, unknown>[],
  addons: [{ transportUrl: 'https://addon.example/manifest.json', manifest: { id: 'ex', name: 'Example', version: '1.0.0' } }] as Record<string, unknown>[],
};

const nuvio = {
  email: 'nu@example.com',
  password: 'pw',
  userId: 'nu-1',
  accessToken: 'at-1',
  refreshToken: 'rt-1',
  profiles: [{ profile_index: 1, name: 'Main', uses_primary_addons: false, pin_enabled: false }],
  library: [] as Record<string, unknown>[],
  watched: [] as Record<string, unknown>[],
  progress: [] as Record<string, unknown>[],
  addons: [] as Record<string, unknown>[],
  collections: [] as unknown[],
  refreshes: 0,
  logins: 0,
  pushes: [] as string[],
};

const reply = (data: unknown, status = 200) =>
  new Response(data === undefined ? '' : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const upsert = (rows: Record<string, unknown>[], incoming: Record<string, unknown>[], key: (row: Record<string, unknown>) => string) => {
  for (const item of incoming) {
    const k = key(item);
    const at = rows.findIndex(r => key(r) === k);
    if (at >= 0) rows[at] = item;
    else rows.push(item);
  }
};

async function fakeFetch(input: Request | string | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const raw = init.body ? String(init.body) : '';
  const body = raw ? (JSON.parse(raw) as Record<string, any>) : {};

  if (url.host === 'v3-cinemeta.strem.io') {
    if (url.pathname === '/manifest.json') return reply(cinemetaManifest);
    const [, , type, file] = url.pathname.split('/');
    const id = (file ?? '').replace('.json', '');
    const m = id === 'tt1' ? meta.series : id === 'tt2' ? meta.movie : undefined;
    return reply(m ? { meta: { ...m, type } } : { error: 'not found' }, m ? 200 : 404);
  }

  if (url.host === 'api.strem.io') {
    const name = url.pathname.split('/').pop();
    switch (name) {
      case 'login':
        return body.email === stremio.email && body.password === stremio.password
          ? reply({ result: { authKey: stremio.authKey } })
          : reply({ error: { code: 2 } });
      case 'getUser':
        return body.authKey === stremio.authKey
          ? reply({ result: { _id: stremio.userId, email: stremio.email } })
          : reply({ error: { code: 1 } });
      case 'datastoreGet':
        return reply({ result: structuredClone(stremio.library) });
      case 'datastorePut':
        upsert(stremio.library, (body.changes ?? []) as Record<string, unknown>[], r => String(r._id));
        return reply({ result: {} });
      case 'addonCollectionGet':
        return reply({ result: { addons: structuredClone(stremio.addons) } });
      case 'addonCollectionSet':
        stremio.addons = structuredClone(body.addons ?? []);
        return reply({ result: {} });
      default:
        return reply({ error: { message: `unknown ${name}` } }, 404);
    }
  }

  if (url.host === 'api.nuvio.tv') {
    if (url.pathname === '/auth/v1/token') {
      const grant = url.searchParams.get('grant_type');
      if (grant === 'password' && body.email === nuvio.email && body.password === nuvio.password) {
        nuvio.logins++;
        nuvio.accessToken = `at-pw-${nuvio.logins}`;
        nuvio.refreshToken = `rt-pw-${nuvio.logins}`;
        return reply({
          access_token: nuvio.accessToken,
          refresh_token: nuvio.refreshToken,
          expires_in: 3600,
          user: { id: nuvio.userId, email: nuvio.email },
        });
      }
      if (grant === 'refresh_token' && body.refresh_token === nuvio.refreshToken) {
        nuvio.refreshes++;
        nuvio.accessToken = `at-${nuvio.refreshes + 1}`;
        nuvio.refreshToken = `rt-${nuvio.refreshes + 1}`;
        return reply({ access_token: nuvio.accessToken, refresh_token: nuvio.refreshToken, expires_in: 3600 });
      }
      return reply({ code: 400, error_code: 'refresh_token_already_used', msg: 'Invalid Refresh Token: Already Used' }, 400);
    }
    if (url.pathname === '/auth/v1/user') return reply({ id: nuvio.userId, email: nuvio.email });
    if (url.pathname === '/rest/v1/addons') {
      const profile = Number((url.searchParams.get('profile_id') ?? 'eq.1').replace('eq.', ''));
      return reply(nuvio.addons.filter(a => Number(a.profile_id ?? 1) === profile));
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const rpc = url.pathname.split('/').pop()!;
      nuvio.pushes.push(rpc);
      switch (rpc) {
        case 'sync_pull_profiles':
          return reply(nuvio.profiles);
        case 'sync_pull_library':
          return reply(nuvio.library.slice(body.p_offset ?? 0, (body.p_offset ?? 0) + (body.p_limit ?? 500)));
        case 'sync_push_library_items':
          upsert(nuvio.library, body.p_items ?? [], r => `${r.content_id}|${r.content_type}`);
          return reply([]);
        case 'sync_delete_library_items': {
          const keys = new Set((body.p_keys ?? []).map((k: any) => `${k.content_id}|${k.content_type}`));
          nuvio.library = nuvio.library.filter(r => !keys.has(`${r.content_id}|${r.content_type}`));
          return reply([]);
        }
        case 'sync_pull_watched_items': {
          const page = body.p_page ?? 1;
          const size = body.p_page_size ?? 900;
          return reply(nuvio.watched.slice((page - 1) * size, page * size));
        }
        case 'sync_push_watched_items':
          upsert(
            nuvio.watched,
            body.p_items ?? [],
            r => `${r.content_id}|${r.season ?? ''}|${r.episode ?? ''}`,
          );
          return reply([]);
        case 'sync_pull_watch_progress':
          return reply(nuvio.progress);
        case 'sync_push_watch_progress':
          upsert(nuvio.progress, body.p_entries ?? [], r => String(r.progress_key));
          return reply([]);
        case 'sync_push_addons':
          nuvio.addons = (body.p_addons ?? []).map((a: any) => ({ ...a, profile_id: body.p_profile_id, url: a.url }));
          return reply([]);
        case 'sync_pull_collections':
          return reply([{ collections_json: nuvio.collections }]);
        case 'sync_push_collections':
          nuvio.collections = body.p_collections_json ?? [];
          return reply([]);
        default:
          return reply({ message: `unknown rpc ${rpc}` }, 404);
      }
    }
  }

  if (url.pathname.endsWith('/manifest.json')) {
    return reply({ id: 'addon.example', name: 'Example Addon', version: '1.0.0' });
  }
  return reply({ error: `no fake for ${url.href}` }, 404);
}

let stremioAccount: string;
let nuvioAccount: string;
let nuvioCredentialId: string;
let forwardSync: string;

beforeAll(() => {
  globalThis.fetch = fakeFetch as unknown as typeof fetch;

  const stremioCred = upsertCredential({
    kind: 'stremio',
    email: stremio.email,
    userId: stremio.userId,
    secret: encrypt(JSON.stringify({ authKey: stremio.authKey })),
  });
  stremioAccount = createAccount({
    credentialId: stremioCred.id,
    kind: 'stremio',
    label: stremio.email,
    profileIndex: 0,
    profileName: null,
  }).id;

  const nuvioCred = upsertCredential({
    kind: 'nuvio',
    email: nuvio.email,
    userId: nuvio.userId,
    // already expired: the client has to refresh before its first call
    secret: encrypt(JSON.stringify({ accessToken: 'stale', refreshToken: 'rt-1', expiresAt: 0, password: nuvio.password })),
  });
  nuvioCredentialId = nuvioCred.id;
  nuvioAccount = createAccount({
    credentialId: nuvioCred.id,
    kind: 'nuvio',
    label: 'Main',
    profileIndex: 1,
    profileName: 'Main',
  }).id;

  forwardSync = createSync({
    sourceId: stremioAccount,
    targetIds: [nuvioAccount],
    scopes: ['addons', 'library', 'watched', 'progress'],
    addonExclude: [],
    mirror: true,
    intervalMin: 0,
    enabled: true,
  }).id;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('stremio → nuvio', () => {
  test('copies library, watched episodes, continue watching and add-ons', async () => {
    const report = await runSync(forwardSync);
    expect(report.ok).toBe(true);
    expect(report.targets[0]?.ok).toBe(true);
    expect(report.targets[0]?.counts.library).toBe(2);
    expect(nuvio.refreshes).toBeGreaterThan(0);

    const ids = nuvio.library.map(r => r.content_id).sort();
    expect(ids).toEqual(['tt1', 'tt2']);
    expect(nuvio.library.find(r => r.content_id === 'tt1')?.name).toBe('Show');

    const episode = nuvio.watched.find(r => r.content_id === 'tt1');
    expect(episode).toMatchObject({ season: 1, episode: 2, content_type: 'series', title: 'Show' });
    expect(nuvio.watched.find(r => r.content_id === 'tt2')?.content_type).toBe('movie');

    expect(nuvio.progress[0]).toMatchObject({ content_id: 'tt1', season: 1, episode: 2, position: 60_000 });
    expect(nuvio.addons.map(a => a.url)).toEqual(['https://addon.example/manifest.json']);
  });

  test('a second run writes nothing', async () => {
    const report = await runSync(forwardSync);
    expect(report.ok).toBe(true);
    expect(report.targets[0]?.counts.library).toBeUndefined();
    expect(report.targets[0]?.counts.watched).toBeUndefined();
    expect(report.targets[0]?.counts.progress).toBeUndefined();
  });

  test('mirror deletes library items the source does not have', async () => {
    nuvio.library.push({
      content_id: 'tt9',
      content_type: 'movie',
      name: 'Extra',
      poster: null,
      added_at: Date.now(),
    });
    const report = await runSync(forwardSync);
    expect(report.targets[0]?.removed.library).toBe(1);
    expect(nuvio.library.some(r => r.content_id === 'tt9')).toBe(false);
    expect(nuvio.pushes).toContain('sync_delete_library_items');
  });
});

describe('nuvio → stremio', () => {
  test('writes library items, add-ons and watched state back', async () => {
    nuvio.library.push({
      content_id: 'tt3',
      content_type: 'movie',
      name: 'Third',
      poster: 'https://img/3.jpg',
      added_at: Date.now(),
    });
    const reverse = createSync({
      sourceId: nuvioAccount,
      targetIds: [stremioAccount],
      scopes: ['addons', 'library', 'watched', 'progress'],
      addonExclude: [],
      mirror: true,
      intervalMin: 0,
      enabled: true,
    });
    const report = await runSync(reverse.id);
    expect(report.ok).toBe(true);
    expect(report.targets[0]?.counts.library).toBe(1);

    const third = stremio.library.find(i => i._id === 'tt3') as any;
    expect(third?.removed).toBe(false);
    expect(third?.name).toBe('Third');
    expect(third?.poster).toBe('https://img/3.jpg');

    const show = stremio.library.find(i => i._id === 'tt1') as any;
    const bf = WatchedBitField.tryParse(show.state.watched, order);
    expect(bf?.watchedVideoIds()).toEqual(['tt1:1:2']);

    expect(stremio.addons.map((a: any) => a.transportUrl)).toEqual(['https://addon.example/manifest.json']);
  });
});

describe('add-on exclusions', () => {
  test('an excluded add-on is removed even when the sync is additive', async () => {
    nuvio.addons = [
      { url: 'https://keep.example/manifest.json', name: 'Keep', enabled: true, sort_order: 0, profile_id: 1 },
      { url: 'https://drop.example/manifest.json', name: 'Drop', enabled: true, sort_order: 1, profile_id: 1 },
    ] as Record<string, unknown>[];
    stremio.addons = [
      { transportUrl: 'https://drop.example/manifest.json', manifest: { id: 'drop', name: 'Drop', version: '1.0.0' } },
      { transportUrl: 'https://old.example/manifest.json', manifest: { id: 'old', name: 'Old', version: '1.0.0' } },
    ] as Record<string, unknown>[];

    const sync = createSync({
      sourceId: nuvioAccount,
      targetIds: [stremioAccount],
      scopes: ['addons'],
      addonExclude: ['https://drop.example/manifest.json'],
      mirror: false,
      intervalMin: 0,
      enabled: true,
    });
    const report = await runSync(sync.id);
    expect(report.ok).toBe(true);
    expect((stremio.addons as any[]).map(a => a.transportUrl).sort()).toEqual([
      'https://keep.example/manifest.json',
      'https://old.example/manifest.json',
    ]);
    expect(report.targets[0]?.removed.addons).toBe(1);
  });
});

describe('cinemeta toggle', () => {
  test('disables and restores Cinemeta, and a sync does not undo it', async () => {
    stremio.addons = [
      {
        transportUrl: 'https://v3-cinemeta.strem.io/manifest.json',
        manifest: structuredClone(cinemetaManifest),
        flags: { official: true, protected: true },
      },
      { transportUrl: 'https://other.example/manifest.json', manifest: { id: 'other', name: 'Other', version: '1.0.0' } },
    ];

    expect(await readCinemetaState({ authKey: stremio.authKey })).toEqual({ found: true, disabled: false });
    await setCinemetaDisabled({ authKey: stremio.authKey }, true);

    const cinemeta = () => stremio.addons.find(a => String(a.transportUrl).includes('cinemeta')) as any;
    expect(isCinemetaDisabled(cinemeta().manifest)).toBe(true);
    expect((stremio.addons.find(a => String(a.transportUrl).includes('other')) as any).manifest.id).toBe('other');

    // A mirror sync keeps the patched manifest instead of reinstalling Cinemeta.
    nuvio.addons = [
      { url: 'https://keep.example/manifest.json', name: 'Keep', enabled: true, sort_order: 0, profile_id: 1 },
    ] as Record<string, unknown>[];
    const sync = createSync({
      sourceId: nuvioAccount,
      targetIds: [stremioAccount],
      scopes: ['addons'],
      addonExclude: [],
      mirror: true,
      intervalMin: 0,
      enabled: true,
    });
    await runSync(sync.id);
    expect(isCinemetaDisabled(cinemeta().manifest)).toBe(true);

    await setCinemetaDisabled({ authKey: stremio.authKey }, false);
    expect(isCinemetaDisabled(cinemeta().manifest)).toBe(false);
    expect(cinemeta().manifest.resources).toContain('meta');
  });
});

describe('disabled add-ons', () => {
  test('a Nuvio target never loses its switched-off add-ons', async () => {
    stremio.addons = [
      { transportUrl: 'https://on.example/manifest.json', manifest: { id: 'on', name: 'On', version: '1.0.0' } },
    ] as Record<string, unknown>[];
    nuvio.addons = [
      { url: 'https://off.example/manifest.json', name: 'Off', enabled: false, sort_order: 0, profile_id: 1 },
    ] as Record<string, unknown>[];

    const sync = createSync({
      sourceId: stremioAccount,
      targetIds: [nuvioAccount],
      scopes: ['addons'],
      addonExclude: [],
      mirror: true,
      intervalMin: 0,
      enabled: true,
    });
    const report = await runSync(sync.id);
    expect(report.ok).toBe(true);
    expect((nuvio.addons as any[]).map(a => [a.url, a.enabled])).toEqual([
      ['https://on.example/manifest.json', true],
      ['https://off.example/manifest.json', false],
    ]);
    expect((await runSync(sync.id)).targets[0]?.counts).toEqual({});
  });
});

describe('nuvio session recovery', () => {
  test('signs in again with the stored password when the refresh token is already used', async () => {
    // Someone else (or a second instance) rotated the token: Supabase answers 400 to our copy.
    nuvio.refreshToken = 'rt-taken-elsewhere';
    nuvio.accessToken = 'at-taken-elsewhere';
    updateCredentialSecret(
      nuvioCredentialId,
      encrypt(JSON.stringify({ accessToken: 'at-dead', refreshToken: 'rt-old', expiresAt: 0, password: nuvio.password })),
    );
    forgetNuvioSession(nuvioCredentialId);
    const before = nuvio.logins;

    const sync = createSync({
      sourceId: nuvioAccount,
      targetIds: [stremioAccount],
      scopes: ['addons'],
      addonExclude: [],
      mirror: false,
      intervalMin: 0,
      enabled: true,
    });
    const report = await runSync(sync.id);
    expect(report.ok).toBe(true);
    expect(nuvio.logins).toBe(before + 1);
  });
});
