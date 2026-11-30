// Stremio's (undocumented) account API, as used by Stremio's own apps.
// Shapes follow stremio-core: src/types/api/request.rs, src/types/library/library_item.rs.

import { airedVideos, findVideo, getMeta } from '../cinemeta.ts';
import { addonKey, normalizeManifestUrl } from '../addons.ts';
import { chunk, iso, mapLimit } from '../config.ts';
import { orderVideoIds, WatchedBitField } from '../bitfield.ts';
import {
  disableCinemetaManifest,
  isCinemeta,
  isCinemetaDisabled,
  type Manifest,
} from '../cinemeta-patch.ts';
import type { Account, AddonEntry, LibraryEntry, ProgressEntry, Scope, ScopePlan, Snapshot, WatchedEntry } from '../model.ts';

const API = 'https://api.strem.io/api/';

export class StremioError extends Error {}

interface ApiError {
  code?: number;
  message?: string;
}

const HINTS: Record<number, string> = {
  1: 'token is invalid or expired',
  2: 'no Stremio account uses that email',
  3: "password doesn't match",
  33: 'this account signs in with Facebook or Apple; use a token instead',
};

async function call<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(API + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: { result?: T; error?: ApiError };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new StremioError(`Stremio ${method}: HTTP ${res.status}: ${text.slice(0, 120)}`);
  }
  if (data.error) {
    throw new StremioError(`Stremio: ${HINTS[data.error.code ?? -1] ?? data.error.message ?? `error ${data.error.code}`}`);
  }
  if (!res.ok) throw new StremioError(`Stremio ${method}: HTTP ${res.status}`);
  return data.result as T;
}

// ---- account ----

export async function stremioLogin(email: string, password: string): Promise<{ authKey: string; userId: string; email: string }> {
  const r = await call<{ authKey: string }>('login', { type: 'Login', email, password, facebook: false });
  const user = await stremioUser(r.authKey);
  return { authKey: r.authKey, userId: user._id, email: user.email ?? email };
}

export async function stremioUser(authKey: string): Promise<{ _id: string; email?: string }> {
  return call<{ _id: string; email?: string }>('getUser', { type: 'GetUser', authKey });
}

export async function stremioCheck(authKey: string): Promise<{ userId: string; email: string }> {
  const user = await stremioUser(authKey);
  return { userId: user._id, email: user.email ?? user._id };
}

// ---- library ----

interface ItemState {
  lastWatched?: string | null;
  timeWatched: number;
  timeOffset: number;
  overallTimeWatched: number;
  timesWatched: number;
  flaggedWatched: number;
  duration: number;
  video_id?: string | null;
  watched?: string | null;
  noNotif: boolean;
  [extra: string]: unknown;
}

export interface StremioItem {
  _id: string;
  name: string;
  type: string;
  poster?: string | null;
  posterShape?: string;
  removed: boolean;
  temp: boolean;
  _ctime?: string | null;
  _mtime: string;
  state: ItemState;
  behaviorHints?: Record<string, unknown>;
  [extra: string]: unknown;
}

interface AddonDescriptor {
  transportUrl: string;
  manifest: { id: string; name: string; version: string; [extra: string]: unknown };
  flags?: { official?: boolean; protected?: boolean };
  [extra: string]: unknown;
}

export async function libraryGet(authKey: string): Promise<StremioItem[]> {
  const items = await call<StremioItem[]>('datastoreGet', {
    authKey,
    collection: 'libraryItem',
    ids: [],
    all: true,
  });
  return items ?? [];
}

async function libraryPut(authKey: string, items: StremioItem[]): Promise<void> {
  await call('datastorePut', { authKey, collection: 'libraryItem', changes: items });
}

export async function addonsGet(authKey: string): Promise<AddonDescriptor[]> {
  const r = await call<{ addons: AddonDescriptor[] }>('addonCollectionGet', {
    type: 'AddonCollectionGet',
    authKey,
    update: true,
  });
  return r.addons ?? [];
}

async function addonsSet(authKey: string, addons: AddonDescriptor[]): Promise<void> {
  await call('addonCollectionSet', { type: 'AddonCollectionSet', authKey, addons });
}

function parseVideoId(seriesId: string, videoId: string | null | undefined): { season: number; episode: number } | undefined {
  if (!videoId?.startsWith(`${seriesId}:`)) return undefined;
  const [s, e] = videoId.slice(seriesId.length + 1).split(':').map(Number);
  return Number.isInteger(s) && Number.isInteger(e) ? { season: s!, episode: e! } : undefined;
}

// ---- read ----

export async function readStremio(account: Account, secret: { authKey: string }, scopes: Scope[]): Promise<Snapshot> {
  const snap: Snapshot = { library: [], watched: [], progress: [], addons: [], collections: [] };
  const wantItems = scopes.some(s => s === 'library' || s === 'watched' || s === 'progress');
  const items = wantItems ? (await libraryGet(secret.authKey)).filter(i => i.type === 'movie' || i.type === 'series') : [];

  if (scopes.includes('library')) {
    snap.library = items.filter(i => !i.removed).map(toLibraryEntry);
  }

  if (scopes.includes('progress')) {
    snap.progress = items.flatMap(i => toProgress(i));
  }

  if (scopes.includes('watched')) {
    const out: WatchedEntry[] = [];
    for (const i of items) {
      if (i.type === 'movie' && (i.state.timesWatched > 0 || i.state.flaggedWatched > 0)) {
        out.push({ id: i._id, type: 'movie', watchedAt: iso(i.state.lastWatched) ?? iso(i._mtime)!, name: i.name || undefined });
      }
    }
    const series = items.filter(i => i.type === 'series' && i.state.watched);
    const perSeries = await mapLimit(series, 6, async (i): Promise<WatchedEntry[]> => {
      const meta = await getMeta('series', i._id);
      if (!meta?.videos.length) return [];
      const bf = WatchedBitField.tryParse(i.state.watched, orderVideoIds(meta.videos));
      if (!bf) return [];
      const lastWatched = iso(i.state.lastWatched) ?? iso(i._mtime)!;
      const byId = new Map(meta.videos.map(v => [v.id, v]));
      const name = i.name || meta.name || undefined;
      return bf.watchedVideoIds().flatMap(vid => {
        const v = byId.get(vid);
        if (v?.season === undefined || v.episode === undefined) return [];
        const released = iso(v.released);
        const watchedAt = vid === i.state.video_id || !released || released > lastWatched ? lastWatched : released;
        return [{ id: i._id, type: 'series' as const, season: v.season, episode: v.episode, watchedAt, name }];
      });
    });
    snap.watched = out.concat(perSeries.flat());
  }

  if (scopes.includes('addons')) {
    snap.addons = (await addonsGet(secret.authKey)).map(d => ({
      manifestUrl: normalizeManifestUrl(d.transportUrl),
      name: d.manifest?.name,
      logo: typeof d.manifest?.logo === 'string' ? d.manifest.logo : undefined,
      enabled: true,
      protected: !!d.flags?.protected,
    }));
  }

  return snap;
}

function toLibraryEntry(i: StremioItem): LibraryEntry {
  return {
    id: i._id,
    type: i.type as 'movie' | 'series',
    name: i.name,
    poster: i.poster ?? undefined,
    addedAt: iso(i._ctime) ?? iso(i._mtime),
  };
}

function toProgress(i: StremioItem): ProgressEntry[] {
  if (!(i.state.timeOffset > 0) || (i.removed && !i.temp)) return [];
  const type = i.type as 'movie' | 'series';
  const ep = type === 'series' ? parseVideoId(i._id, i.state.video_id) : undefined;
  if (type === 'series' && !ep) return [];
  return [
    {
      id: i._id,
      type,
      season: ep?.season,
      episode: ep?.episode,
      positionMs: i.state.timeOffset,
      durationMs: i.state.duration,
      updatedAt: iso(i.state.lastWatched) ?? iso(i._mtime)!,
      name: i.name,
      poster: i.poster ?? undefined,
    },
  ];
}

// ---- write ----

export interface WriteResult {
  counts: Record<string, number>;
  removed: Record<string, number>;
  skipped: { what: string; reason: string }[];
}

export async function writeStremio(
  account: Account,
  secret: { authKey: string },
  plan: ScopePlan,
): Promise<WriteResult> {
  const result: WriteResult = { counts: {}, removed: {}, skipped: [] };
  const now = new Date().toISOString();
  const items = new Map((await libraryGet(secret.authKey)).map(i => [i._id, i]));
  const touched = new Map<string, StremioItem>();

  const getOrCreate = async (id: string, type: 'movie' | 'series', hint?: { name?: string; poster?: string }) => {
    let item = touched.get(id) ?? (items.has(id) ? structuredClone(items.get(id)!) : undefined);
    if (!item) {
      let name = hint?.name;
      let poster = hint?.poster;
      if (!name || !poster) {
        const meta = await getMeta(type, id).catch(() => undefined);
        name ||= meta?.name;
        poster ||= meta?.poster;
      }
      item = {
        _id: id,
        name: name ?? id,
        type,
        poster: poster ?? null,
        posterShape: 'poster',
        // New items start outside the library, which is how Stremio stores watched-only titles.
        removed: true,
        temp: true,
        _ctime: now,
        _mtime: now,
        state: {
          lastWatched: null,
          timeWatched: 0,
          timeOffset: 0,
          overallTimeWatched: 0,
          timesWatched: 0,
          flaggedWatched: 0,
          duration: 0,
          video_id: null,
          watched: null,
          noNotif: false,
        },
        behaviorHints: { defaultVideoId: null, featuredVideoId: null, hasScheduledVideos: false },
      };
    }
    touched.set(id, item);
    return item;
  };

  for (const e of plan.libraryAdd) {
    const item = await getOrCreate(e.id, e.type, e);
    item.removed = false;
    item.temp = false;
    if (e.addedAt && (!item._ctime || item._ctime > e.addedAt)) item._ctime = e.addedAt;
    result.counts.library = (result.counts.library ?? 0) + 1;
  }

  for (const e of plan.libraryRemove) {
    if (touched.has(e.id)) continue;
    const item = items.get(e.id);
    if (!item || item.removed) continue;
    const copy = structuredClone(item);
    copy.removed = true;
    copy.temp = false;
    touched.set(e.id, copy);
    result.removed.library = (result.removed.library ?? 0) + 1;
  }

  for (const e of plan.watchedAdd.filter(w => w.type === 'movie')) {
    const item = await getOrCreate(e.id, 'movie', e);
    item.state.timesWatched = Math.max(1, item.state.timesWatched);
    item.state.flaggedWatched = 1;
    if (!item.state.lastWatched || e.watchedAt > item.state.lastWatched) item.state.lastWatched = e.watchedAt;
    result.counts.watched = (result.counts.watched ?? 0) + 1;
  }

  const bySeries = new Map<string, WatchedEntry[]>();
  for (const e of plan.watchedAdd) {
    if (e.type !== 'series') continue;
    const list = bySeries.get(e.id) ?? [];
    list.push(e);
    bySeries.set(e.id, list);
  }
  for (const [id, episodes] of bySeries) {
    const meta = await getMeta('series', id);
    if (!meta?.videos.length) {
      result.skipped.push({ what: id, reason: 'no episode list on Cinemeta, watched episodes not written' });
      continue;
    }
    const existing = touched.get(id) ?? items.get(id);
    const bf = WatchedBitField.tryParse(existing?.state.watched, orderVideoIds(meta.videos));
    if (!bf) {
      result.skipped.push({ what: id, reason: "Stremio's watched state for this series can't be read, left untouched" });
      continue;
    }
    const item = await getOrCreate(id, 'series', meta);
    for (const e of episodes) {
      if (e.season === undefined || e.episode === undefined) {
        for (const v of airedVideos(meta)) if (bf.setVideo(v.id, true)) item.state.timesWatched++;
      } else {
        const v = findVideo(meta, e.season, e.episode);
        if (!v) {
          result.skipped.push({ what: `${id} S${e.season}E${e.episode}`, reason: 'episode not on Cinemeta' });
          continue;
        }
        if (bf.setVideo(v.id, true)) item.state.timesWatched++;
      }
      if (!item.state.lastWatched || e.watchedAt > item.state.lastWatched) item.state.lastWatched = e.watchedAt;
      result.counts.watched = (result.counts.watched ?? 0) + 1;
    }
    item.state.watched = bf.toString();
  }

  for (const p of plan.progressAdd) {
    const item = await getOrCreate(p.id, p.type, p);
    let videoId = p.id;
    if (p.type === 'series' && p.season !== undefined && p.episode !== undefined) {
      const meta = await getMeta('series', p.id);
      videoId = (meta && findVideo(meta, p.season, p.episode)?.id) ?? `${p.id}:${p.season}:${p.episode}`;
    }
    item.state.video_id = videoId;
    item.state.timeOffset = Math.max(1, Math.round(p.positionMs));
    item.state.duration = Math.round(p.durationMs);
    if (!item.state.lastWatched || p.updatedAt > item.state.lastWatched) item.state.lastWatched = p.updatedAt;
    // Continue Watching needs the item in the library or marked temporary.
    if (item.removed) item.temp = true;
    result.counts.progress = (result.counts.progress ?? 0) + 1;
  }

  if (touched.size) {
    const list = [...touched.values()].map(i => ({ ...i, _mtime: now }));
    for (const part of chunk(list, 50)) await libraryPut(secret.authKey, part);
  }

  if (plan.addons) {
    const current = await addonsGet(secret.authKey);
    const byKey = new Map(current.map(d => [addonKey(d.transportUrl), d]));
    const wanted = plan.addons.filter(a => a.enabled !== false);
    const out = (
      await mapLimit(wanted, 6, async a => {
        const have = byKey.get(addonKey(a.manifestUrl));
        if (have) return have;
        const d = await descriptor(a.manifestUrl);
        if (!d) result.skipped.push({ what: a.name ?? a.manifestUrl, reason: "manifest couldn't be loaded" });
        return d;
      })
    ).filter((d): d is AddonDescriptor => !!d);

    // The plan already decided the full list (source + anything kept from the target), so write it
    // as-is. Stremio can't disable add-ons: a disabled one simply isn't installed here.
    // Protected add-ons can't be removed: put back any the source list left out.
    const present = new Set(out.map(d => addonKey(d.transportUrl)));
    current.forEach((d, i) => {
      if (d.flags?.protected && !present.has(addonKey(d.transportUrl))) out.splice(Math.min(i, out.length), 0, d);
    });
    const keep = new Set(out.map(d => addonKey(d.transportUrl)));
    const before = new Set(current.map(d => addonKey(d.transportUrl)));
    result.counts.addons = out.filter(d => !before.has(addonKey(d.transportUrl))).length;
    result.removed.addons = current.filter(d => !keep.has(addonKey(d.transportUrl))).length;
    await addonsSet(secret.authKey, out);
  }

  return result;
}

async function fetchManifest(manifestUrl: string): Promise<AddonDescriptor['manifest'] | undefined> {
  try {
    const res = await fetch(normalizeManifestUrl(manifestUrl), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const manifest = (await res.json()) as AddonDescriptor['manifest'];
    if (!manifest?.id || !manifest.name) return undefined;
    return manifest;
  } catch {
    return undefined;
  }
}

async function descriptor(manifestUrl: string): Promise<AddonDescriptor | undefined> {
  const url = normalizeManifestUrl(manifestUrl);
  const manifest = await fetchManifest(url);
  return manifest ? { transportUrl: url, manifest, flags: { official: false, protected: false } } : undefined;
}

// ---- Cinemeta ----

export interface CinemetaState {
  found: boolean;
  disabled: boolean;
}

/** Reads the Cinemeta manifest Stremio has stored and reports whether it still serves anything. */
export async function readCinemetaState(secret: { authKey: string }): Promise<CinemetaState> {
  const addons = await addonsGet(secret.authKey);
  const entry = addons.find(a => isCinemeta(a.manifest, a.transportUrl));
  if (!entry) return { found: false, disabled: false };
  return { found: true, disabled: isCinemetaDisabled(entry.manifest) };
}

/**
 * Disables Cinemeta by editing its stored manifest (it stays installed: Stremio protects it),
 * or restores the original manifest fetched from its transport URL.
 */
export async function setCinemetaDisabled(secret: { authKey: string }, disabled: boolean): Promise<CinemetaState> {
  const addons = await addonsGet(secret.authKey);
  const index = addons.findIndex(a => isCinemeta(a.manifest, a.transportUrl));
  if (index === -1) throw new StremioError('Cinemeta is not installed on this account');
  const entry = addons[index]!;
  const original = await fetchManifest(entry.transportUrl);

  let manifest: AddonDescriptor['manifest'];
  if (disabled) {
    // Prefer the pristine manifest as the base so removals never compound.
    manifest = disableCinemetaManifest((original ?? entry.manifest) as Manifest) as AddonDescriptor['manifest'];
  } else {
    if (!original) throw new StremioError("couldn't load Cinemeta's original manifest; try again");
    manifest = original;
  }

  await addonsSet(
    secret.authKey,
    addons.map((a, i) => (i === index ? { ...a, manifest } : a)),
  );
  return { found: true, disabled };
}
