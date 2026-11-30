/** Stremio and Nuvio spell the same manifest URL differently; compare on this. */
export function normalizeManifestUrl(url: string): string {
  const trimmed = String(url || '').trim().replace(/^stremio:\/\//i, 'https://');
  return trimmed.replace(/\/+$/, '');
}

export const addonKey = (url: string) => normalizeManifestUrl(url).toLowerCase();
