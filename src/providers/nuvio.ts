// Nuvio's account backend: a Supabase instance (GoTrue auth + PostgREST RPCs).
// RPC names and payloads follow Nuvio's own app (NuvioMedia/NuvioMobile).

import { getMeta } from '../cinemeta.ts';
import { chunk, decrypt, encrypt, iso, mapLimit, NUVIO_ANON_KEY, NUVIO_API } from '../config.ts';
import { db, updateCredentialSecret } from '../db.ts';
import type {
  Account,
  AddonEntry,
  Credential,
  LibraryEntry,
  ProgressEntry,
  Scope,
  ScopePlan,
  Snapshot,
  WatchedEntry,
} from '../model.ts';

export class NuvioError extends Error {}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Encrypted with the rest of the session so a burned refresh token can fall back to a password grant. */
  password?: string;
}

export interface NuvioProfile {
  index: number;
  name: string;
  usesPrimaryAddons: boolean;
  pin: boolean;
}

const FAILOVER = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function request(path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    let res: Response;
    try {
      res = await fetch(NUVIO_API + path, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      lastError = e;
      await sleep(500 * (attempt + 1));
      continue;
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) || 2 ** attempt;
      lastError = new NuvioError('Nuvio rate limit; try again in a few minutes');
      await sleep(Math.min(wait, 30) * 1000);
      continue;
    }
    if (FAILOVER.has(res.status)) {
      lastError = new NuvioError(`Nuvio is unreachable (HTTP ${res.status})`);
      await sleep(500 * (attempt + 1));
      continue;
    }
    return res;
  }
  throw lastError instanceof Error ? lastError : new NuvioError('Nuvio is unreachable');
}

const anonHeaders = { apikey: NUVIO_ANON_KEY, 'Content-Type': 'application/json' };

async function json<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new NuvioError(`${what}: HTTP ${res.status}`);
  }
  if (!res.ok) {
    const d = data as { message?: string; msg?: string; error_description?: string; error?: string; hint?: string } | null;
    throw new NuvioError(`${what}: ${d?.error_description || d?.msg || d?.message || d?.error || d?.hint || `HTTP ${res.status}`}`);
  }
  return data as T;
}

interface RawSession {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  expires_at?: number;
  user?: { id: string; email?: string };
}

const toSession = (s: RawSession, password?: string): Session => ({
  accessToken: s.access_token,
  refreshToken: s.refresh_token,
  expiresAt: s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600),
  password,
});

// ---- sign-in ----

export async function nuvioLogin(
  email: string,
  password: string,
): Promise<{ userId: string; email: string; session: Session; profiles: NuvioProfile[] }> {
  const raw = await json<RawSession>(
    await request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: anonHeaders,
      body: JSON.stringify({ email, password }),
    }),
    'Nuvio sign-in',
  );
  const user = raw.user ?? (await nuvioUser(raw.access_token));
  const profiles = await nuvioProfiles(raw.access_token);
  return { userId: user.id, email: user.email ?? email, session: toSession(raw, password), profiles };
}

export async function nuvioUser(accessToken: string): Promise<{ id: string; email?: string }> {
  return json(
    await request('/auth/v1/user', {
      method: 'GET',
      headers: { apikey: NUVIO_ANON_KEY, Authorization: `Bearer ${accessToken}` },
    }),
    'Nuvio user',
  );
}

export async function nuvioProfiles(accessToken: string): Promise<NuvioProfile[]> {
  const rows = await json<{ profile_index: number; name: string; uses_primary_addons?: boolean; pin_enabled?: boolean }[]>(
    await request('/rest/v1/rpc/sync_pull_profiles', {
      method: 'POST',
      headers: { ...anonHeaders, Authorization: `Bearer ${accessToken}` },
      body: '{}',
    }),
    'Nuvio profiles',
  );
  const list = (rows ?? []).map(p => ({
    index: p.profile_index,
    name: p.name || `Profile ${p.profile_index + 1}`,
    usesPrimaryAddons: !!p.uses_primary_addons,
    pin: !!p.pin_enabled,
  }));
  list.sort((a, b) => a.index - b.index);
  return list.length ? list : [{ index: 1, name: 'Main', usesPrimaryAddons: false, pin: false }];
}

// ---- session store ----

const cache = new Map<string, Session>();
const locks = new Map<string, Promise<Session>>();

function loadSession(cred: Credential): Session {
  const hit = cache.get(cred.id);
  if (hit) return hit;
  const parsed = JSON.parse(decrypt(cred.secret)) as Session;
  if (!parsed.accessToken || !parsed.refreshToken) throw new NuvioError('stored Nuvio session is incomplete');
  cache.set(cred.id, parsed);
  return parsed;
}

function storeSession(cred: Credential, session: Session): void {
  cache.set(cred.id, session);
  const sealed = encrypt(JSON.stringify(session));
  cred.secret = sealed;
  updateCredentialSecret(cred.id, sealed);
}

/** Replace the in-memory session after the app signs in again (credentials upsert keeps the same id). */
export function rememberNuvioSession(credentialId: string, session: Session): void {
  cache.set(credentialId, session);
}

export function forgetNuvioSession(credentialId: string): void {
  cache.delete(credentialId);
  locks.delete(credentialId);
}

async function passwordSession(cred: Credential, password: string): Promise<Session> {
  const raw = await json<RawSession>(
    await request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: anonHeaders,
      body: JSON.stringify({ email: cred.email, password }),
    }),
    'Nuvio sign-in',
  );
  const next = toSession(raw, password);
  storeSession(cred, next);
  return next;
}

async function refreshSession(cred: Credential, session: Session): Promise<Session> {
  const res = await request('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: anonHeaders,
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  });
  // Refresh tokens rotate once: if it was already used or revoked, Supabase answers 400/401
  // and the whole family is dead. Sign in again with the stored password instead.
  if (!res.ok && session.password && [400, 401, 403].includes(res.status)) {
    return passwordSession(cred, session.password);
  }
  const raw = await json<RawSession>(res, 'Nuvio session refresh');
  const next = toSession(raw, session.password);
  storeSession(cred, next);
  return next;
}

// ---- client ----

export class NuvioClient {
  private readonly cred: Credential;

  constructor(cred: Credential) {
    this.cred = cred;
    loadSession(cred);
  }

  /** Always read the shared per-credential session: another client or profile may have refreshed it. */
  private session(): Session {
    return loadSession(this.cred);
  }

  private async fresh(): Promise<void> {
    if (this.session().expiresAt - 120 < Date.now() / 1000) await this.refresh();
  }

  /** Refresh tokens work once, so concurrent callers share one refresh. */
  refresh(): Promise<Session> {
    const running = locks.get(this.cred.id);
    if (running) return running;
    const cred = this.cred;
    const p = refreshSession(cred, loadSession(cred)).finally(() => {
      if (locks.get(cred.id) === p) locks.delete(cred.id);
    });
    locks.set(cred.id, p);
    return p;
  }

  private async authed(path: string, method: string, body?: unknown): Promise<Response> {
    await this.fresh();
    const send = () => {
      const session = this.session();
      return request(path, {
        method,
        headers: { ...anonHeaders, Authorization: `Bearer ${session.accessToken}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    };
    const token = this.session().accessToken;
    let res = await send();
    if (res.status === 401) {
      if (this.session().accessToken === token) await this.refresh();
      res = await send();
    }
    return res;
  }

  async rpc<T>(name: string, params: Record<string, unknown> = {}): Promise<T> {
    return json<T>(await this.authed(`/rest/v1/rpc/${name}`, 'POST', params), `Nuvio ${name}`);
  }

  async select<T>(query: string): Promise<T> {
    return json<T>(await this.authed(`/rest/v1/${query}`, 'GET'), 'Nuvio query');
  }
}

export function openNuvio(account: Account): NuvioClient {
  const cred = db.query<Credential, [string]>('SELECT * FROM credentials WHERE id = ?').get(account.credentialId);
  if (!cred) throw new NuvioError('account is missing its credentials');
  return new NuvioClient(cred);
}

// ---- read ----

const normType = (t: string): 'movie' | 'series' | undefined => {
  const x = t.toLowerCase();
  if (x === 'movie' || x === 'film') return 'movie';
  if (['series', 'show', 'tv', 'tvshow', 'anime'].includes(x)) return 'series';
  return undefined;
};

const syncable = (id: string) => !id.startsWith('srv1:');

function watchedAtMs(v: number): number {
  if (v >= 19000101000000 && v <= 29991231235959) {
    const s = String(Math.trunc(v));
    return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
  }
  return v;
}

interface LibraryRow {
  content_id: string;
  content_type: string;
  name: string;
  poster?: string | null;
  added_at: number;
}

interface WatchedRow {
  content_id: string;
  content_type: string;
  title: string;
  season: number | null;
  episode: number | null;
  watched_at: number;
}

interface ProgressRow {
  content_id: string;
  content_type: string;
  video_id: string;
  season: number | null;
  episode: number | null;
  position: number;
  duration: number;
  last_watched: number;
  progress_key: string;
}

interface AddonRow {
  url: string;
  name?: string | null;
  enabled?: boolean;
  sort_order?: number;
}

export async function readNuvio(account: Account, client: NuvioClient, scopes: Scope[]): Promise<Snapshot> {
  const snap: Snapshot = { library: [], watched: [], progress: [], addons: [], collections: [] };
  const pid = account.profileIndex;

  if (scopes.includes('library')) {
    const rows: LibraryRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = await client.rpc<LibraryRow[]>('sync_pull_library', { p_profile_id: pid, p_limit: 500, p_offset: offset });
      rows.push(...page);
      if (page.length < 500) break;
    }
    snap.library = rows.flatMap((r): LibraryEntry[] => {
      const type = normType(r.content_type);
      if (!type || !syncable(r.content_id)) return [];
      return [{ id: r.content_id, type, name: r.name, poster: r.poster ?? undefined, addedAt: iso(r.added_at) }];
    });
  }

  if (scopes.includes('watched')) {
    const rows: WatchedRow[] = [];
    for (let page = 1; ; page++) {
      const batch = await client.rpc<WatchedRow[]>('sync_pull_watched_items', {
        p_profile_id: pid,
        p_page: page,
        p_page_size: 900,
      });
      rows.push(...batch);
      if (batch.length < 900) break;
    }
    snap.watched = rows.flatMap((r): WatchedEntry[] => {
      const type = normType(r.content_type);
      if (!type || !syncable(r.content_id)) return [];
      const ep = r.season !== null && r.episode !== null ? { season: r.season, episode: r.episode } : {};
      return [{ id: r.content_id, type, ...ep, watchedAt: iso(watchedAtMs(r.watched_at))!, name: r.title || undefined }];
    });
  }

  if (scopes.includes('progress')) {
    const rows = await client.rpc<ProgressRow[]>('sync_pull_watch_progress', { p_profile_id: pid, p_limit: 10000 });
    snap.progress = rows.flatMap((r): ProgressEntry[] => {
      const type = normType(r.content_type);
      if (!type || !syncable(r.content_id)) return [];
      const ep = r.season !== null && r.episode !== null ? { season: r.season, episode: r.episode } : {};
      return [
        {
          id: r.content_id,
          type,
          ...ep,
          positionMs: r.position,
          durationMs: r.duration,
          updatedAt: iso(r.last_watched) ?? new Date(0).toISOString(),
        },
      ];
    });
  }

  if (scopes.includes('addons')) {
    snap.addons = await readAddons(client, addonProfileId(account));
  }

  if (scopes.includes('collections')) {
    const rows = await client.rpc<{ collections_json?: unknown }[]>('sync_pull_collections', { p_profile_id: pid });
    const raw = rows?.[0]?.collections_json;
    const parsed = typeof raw === 'string' ? safeJson(raw) : raw;
    snap.collections = Array.isArray(parsed) ? parsed : [];
  }

  return snap;
}

/** A secondary profile can be set to show the main profile's add-ons; it has no list of its own. */
function addonProfileId(account: Account): number {
  return account.profileIndex !== 1 && account.usesPrimaryAddons ? 1 : account.profileIndex;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return [];
  }
}

async function readAddons(client: NuvioClient, profileId: number): Promise<AddonEntry[]> {
  const rows = await client.select<AddonRow[]>(
    `addons?select=url,name,enabled,sort_order&profile_id=eq.${profileId}&order=sort_order.asc`,
  );
  return (rows ?? []).map(r => ({
    manifestUrl: r.url,
    name: r.name || undefined,
    enabled: r.enabled ?? true,
  }));
}

// ---- write ----

export interface NuvioWriteResult {
  counts: Record<string, number>;
  removed: Record<string, number>;
  skipped: { what: string; reason: string }[];
}

export async function writeNuvio(
  account: Account,
  client: NuvioClient,
  plan: ScopePlan,
): Promise<NuvioWriteResult> {
  const result: NuvioWriteResult = { counts: {}, removed: {}, skipped: [] };
  const pid = account.profileIndex;
  const origin = { p_origin_client_id: `stremio-nuvio-sync-${account.id.slice(0, 8)}` };

  const names = new Map<string, string>();
  for (const e of [...plan.libraryAdd, ...plan.watchedAdd, ...plan.progressAdd]) if (e.name) names.set(e.id, e.name);
  const missing = [
    ...new Map(
      [...plan.libraryAdd, ...plan.progressAdd]
        .filter(e => !e.name && !names.has(e.id))
        .map(e => [e.id, e.type] as const),
    ),
  ];
  await mapLimit(missing, 6, async ([id, type]) => {
    const meta = await getMeta(type, id);
    if (meta?.name) names.set(id, meta.name);
  });

  if (plan.libraryAdd.length) {
    const rows = await mapLimit(plan.libraryAdd, 8, async e => {
      let poster = e.poster;
      if (!poster) poster = (await getMeta(e.type, e.id).catch(() => undefined))?.poster;
      return {
        content_id: e.id,
        content_type: e.type,
        name: e.name || names.get(e.id) || '',
        poster: poster ?? null,
        poster_shape: 'POSTER',
        background: null,
        release_info: null,
        genres: [],
        added_at: e.addedAt ? Date.parse(e.addedAt) || Date.now() : Date.now(),
      };
    });
    for (const part of chunk(rows, 500)) {
      await client.rpc('sync_push_library_items', { p_profile_id: pid, p_items: part, ...origin });
    }
    result.counts.library = rows.length;
  }

  if (plan.libraryRemove.length) {
    const keys = plan.libraryRemove.map(e => ({ content_id: e.id, content_type: e.type }));
    for (const part of chunk(keys, 500)) {
      await client.rpc('sync_delete_library_items', { p_profile_id: pid, p_keys: part, ...origin });
    }
    result.removed.library = keys.length;
  }

  if (plan.watchedAdd.length) {
    const rows = plan.watchedAdd.map(w => ({
      content_id: w.id,
      content_type: w.type,
      title: w.name ?? names.get(w.id) ?? '',
      season: w.season ?? null,
      episode: w.episode ?? null,
      watched_at: Date.parse(w.watchedAt) || Date.now(),
    }));
    for (const part of chunk(rows, 300)) {
      await client.rpc('sync_push_watched_items', { p_profile_id: pid, p_items: part, ...origin });
    }
    result.counts.watched = rows.length;
  }

  if (plan.progressAdd.length) {
    const existing = await client
      .rpc<ProgressRow[]>('sync_pull_watch_progress', { p_profile_id: pid, p_limit: 10000 })
      .catch(() => [] as ProgressRow[]);
    const keys = new Map(existing.map(r => [`${r.content_id}|${r.season ?? -1}|${r.episode ?? -1}`, r.progress_key]));
    const rows = plan.progressAdd.flatMap(p => {
      if (!(p.durationMs > 0)) {
        result.skipped.push({ what: p.name ?? p.id, reason: 'unknown video length, Nuvio would show it at 0%' });
        return [];
      }
      const season = p.season ?? null;
      const episode = p.episode ?? null;
      return [
        {
          content_id: p.id,
          content_type: p.type,
          video_id: season !== null && episode !== null ? `${p.id}:${season}:${episode}` : p.id,
          season,
          episode,
          position: Math.round(p.positionMs),
          duration: Math.round(p.durationMs),
          last_watched: Date.parse(p.updatedAt) || Date.now(),
          progress_key:
            keys.get(`${p.id}|${season ?? -1}|${episode ?? -1}`) ??
            (season !== null && episode !== null ? `${p.id}_s${season}e${episode}` : p.id),
        },
      ];
    });
    for (const part of chunk(rows, 100)) {
      await client.rpc('sync_push_watch_progress', { p_profile_id: pid, p_entries: part, ...origin });
    }
    result.counts.progress = rows.length;
  }

  if (plan.addons && addonProfileId(account) !== account.profileIndex) {
    result.skipped.push({
      what: 'add-ons',
      reason: "this profile uses the main profile's add-ons; sync add-ons to the main profile instead",
    });
  } else if (plan.addons) {
    const rows = plan.addons.map((a, i) => ({
      url: a.manifestUrl,
      name: a.name ?? '',
      enabled: a.enabled ?? true,
      sort_order: i,
    }));
    // Full replace: whatever isn't in this list is gone from the profile.
    await client.rpc('sync_push_addons', { p_profile_id: pid, p_addons: rows, ...origin });
    result.counts.addons = rows.length;
  }

  if (plan.collections) {
    await client.rpc('sync_push_collections', { p_profile_id: pid, p_collections_json: plan.collections });
    result.counts.collections = Array.isArray(plan.collections) ? plan.collections.length : 0;
  }

  return result;
}
