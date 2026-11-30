// Cinemeta can't be removed (Stremio marks it protected), but its stored manifest can be
// edited: drop the `meta` resource and the catalogs/search, and the add-on stays installed
// while serving nothing, letting another metadata add-on take over.
//
// Same approach as Cinebye and stremio-account-manager. Restoring means re-fetching the
// original manifest from its transport URL.

export interface Manifest {
  id?: string;
  name?: string;
  resources?: unknown[];
  catalogs?: unknown[];
  [key: string]: unknown;
}

const STANDARD_CATALOGS = ['top', 'year', 'imdbRating'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const resourceName = (resource: unknown): string | undefined => {
  if (typeof resource === 'string') return resource;
  if (isObject(resource) && typeof resource.name === 'string') return resource.name;
  return undefined;
};

const catalogId = (catalog: unknown): string => (isObject(catalog) ? String(catalog.id ?? '') : '');

export function isCinemeta(manifest: Manifest | undefined, transportUrl = ''): boolean {
  if (!manifest) return false;
  return (
    manifest.id === 'com.linvo.cinemeta' ||
    manifest.name === 'Cinemeta' ||
    /cinemeta\.strem\.io/i.test(transportUrl)
  );
}

/** True when the stored manifest has already been neutralised. */
export function isCinemetaDisabled(manifest: Manifest): boolean {
  const resources = Array.isArray(manifest.resources) ? manifest.resources : [];
  const catalogs = Array.isArray(manifest.catalogs) ? manifest.catalogs : [];
  const hasMeta = resources.some(r => resourceName(r) === 'meta');
  const hasStandard = catalogs.some(c => STANDARD_CATALOGS.some(id => catalogId(c).includes(id)));
  return !hasMeta && !hasStandard;
}

/** Removes metadata, search and the standard catalogs. Idempotent. */
export function disableCinemetaManifest(manifest: Manifest): Manifest {
  const resources = (Array.isArray(manifest.resources) ? manifest.resources : []).filter(
    r => resourceName(r) !== 'meta',
  );
  const catalogs = (Array.isArray(manifest.catalogs) ? manifest.catalogs : [])
    .filter(c => catalogId(c) !== 'cinemeta.search')
    .filter(c => !STANDARD_CATALOGS.some(id => catalogId(c).includes(id)))
    .map(c => {
      if (!isObject(c) || !Array.isArray(c.extra)) return c;
      return { ...c, extra: c.extra.filter(e => !(isObject(e) && e.name === 'search')) };
    });
  return { ...manifest, resources, catalogs };
}
