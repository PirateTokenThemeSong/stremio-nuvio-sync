export type Kind = 'stremio' | 'nuvio';
export type MediaType = 'movie' | 'series';
export const SCOPES = ['addons', 'library', 'progress', 'watched', 'collections'] as const;
export type Scope = (typeof SCOPES)[number];

/** A title saved to the user's library. */
export interface LibraryEntry {
  id: string;
  type: MediaType;
  name: string;
  poster?: string;
  addedAt?: string;
}

/** A watched movie, or one watched episode of a series. */
export interface WatchedEntry {
  id: string;
  type: MediaType;
  season?: number;
  episode?: number;
  watchedAt: string;
  name?: string;
}

/** Unfinished playback: what shows up in Continue Watching. */
export interface ProgressEntry {
  id: string;
  type: MediaType;
  season?: number;
  episode?: number;
  positionMs: number;
  durationMs: number;
  updatedAt: string;
  name?: string;
  poster?: string;
}

/** An installed add-on, identified by its manifest URL. */
export interface AddonEntry {
  manifestUrl: string;
  name?: string;
  logo?: string;
  enabled?: boolean;
  protected?: boolean;
}

export interface Snapshot {
  library: LibraryEntry[];
  watched: WatchedEntry[];
  progress: ProgressEntry[];
  addons: AddonEntry[];
  collections: unknown[];
}

/** What is missing on the target, plus the add-on list to write. */
export interface ScopePlan {
  libraryAdd: LibraryEntry[];
  libraryRemove: LibraryEntry[];
  watchedAdd: WatchedEntry[];
  progressAdd: ProgressEntry[];
  addons: AddonEntry[] | null;
  collections: unknown[] | null;
}

export interface Account {
  id: string;
  credentialId: string;
  kind: Kind;
  label: string;
  email: string;
  profileIndex: number;
  profileName: string | null;
  /** Nuvio: this profile shows another profile's add-ons, so it has none of its own. */
  usesPrimaryAddons: boolean;
  createdAt: number;
}

export interface Credential {
  id: string;
  kind: Kind;
  email: string;
  userId: string;
  secret: string;
  createdAt: number;
}

export interface SyncLink {
  id: string;
  sourceId: string;
  targetIds: string[];
  scopes: Scope[];
  /** Manifest URLs that must never be copied (and are removed from targets). */
  addonExclude: string[];
  mirror: boolean;
  intervalMin: number;
  enabled: boolean;
  createdAt: number;
  lastRunAt: number | null;
}

export interface TargetReport {
  targetId: string;
  label: string;
  ok: boolean;
  counts: Record<string, number>;
  removed: Record<string, number>;
  skipped: { what: string; reason: string }[];
  error?: string;
  durationMs: number;
}

export interface RunReport {
  id: string;
  syncId: string;
  startedAt: number;
  finishedAt: number;
  ok: boolean;
  targets: TargetReport[];
  error?: string;
}
