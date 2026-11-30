// Cinemeta: the catalogue Stremio ships with. Used for episode lists (Stremio's watched bitfield
// is ordered by them) and to fill in names and posters that Nuvio stores on every row.

import type { MediaType } from './model.ts';

const BASE = 'https://v3-cinemeta.strem.io/meta';

export interface MetaVideo {
  id: string;
  season?: number;
  episode?: number;
  name?: string;
  released?: string;
}

export interface Meta {
  id: string;
  type: MediaType;
  name: string;
  poster?: string;
  background?: string;
  year?: string;
  videos: MetaVideo[];
}

const cache = new Map<string, Meta | null>();
const MAX_CACHE = 2000;

export async function getMeta(type: MediaType, id: string): Promise<Meta | undefined> {
  const key = `${type}:${id}`;
  if (cache.has(key)) return cache.get(key) ?? undefined;
  try {
    const res = await fetch(`${BASE}/${type}/${encodeURIComponent(id)}.json`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { meta?: Meta };
    const meta = body.meta ? { ...body.meta, videos: body.meta.videos ?? [] } : null;
    if (cache.size > MAX_CACHE) cache.clear();
    cache.set(key, meta);
    return meta ?? undefined;
  } catch {
    if (cache.size > MAX_CACHE) cache.clear();
    cache.set(key, null);
    return undefined;
  }
}

/** Episodes that have already aired; unreleased ones are never marked watched. */
export function airedVideos(meta: Meta): MetaVideo[] {
  const now = Date.now();
  return meta.videos.filter(v => {
    if (v.season === undefined || v.episode === undefined) return false;
    if (!v.released) return true;
    const t = Date.parse(v.released);
    return Number.isNaN(t) || t <= now;
  });
}

export function findVideo(meta: Meta, season: number, episode: number): MetaVideo | undefined {
  return meta.videos.find(v => v.season === season && v.episode === episode);
}
