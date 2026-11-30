import { describe, expect, test } from 'bun:test';
import { disableCinemetaManifest, isCinemeta, isCinemetaDisabled, type Manifest } from '../src/cinemeta-patch.ts';

const original: Manifest = {
  id: 'com.linvo.cinemeta',
  name: 'Cinemeta',
  version: '3.0.14',
  resources: ['catalog', 'meta', 'addon_catalog'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: [
    { type: 'movie', id: 'top', extra: [{ name: 'genre' }, { name: 'search' }, { name: 'skip' }] },
    { type: 'series', id: 'top', extra: [{ name: 'genre' }, { name: 'search' }] },
    { type: 'movie', id: 'year', extra: [{ name: 'genre', isRequired: true }] },
    { type: 'series', id: 'imdbRating' },
    { type: 'series', id: 'cinemeta.search' },
    { type: 'series', id: 'last-videos', extra: [{ name: 'lastVideosIds', isRequired: true }] },
    { type: 'series', id: 'calendar-videos', extra: [{ name: 'calendarVideosIds', isRequired: true }] },
  ],
};

describe('cinemeta manifest patch', () => {
  test('detects the add-on by id, name or transport url', () => {
    expect(isCinemeta({ id: 'com.linvo.cinemeta' })).toBe(true);
    expect(isCinemeta({ name: 'Cinemeta' })).toBe(true);
    expect(isCinemeta({ id: 'x' }, 'https://v3-cinemeta.strem.io/manifest.json')).toBe(true);
    expect(isCinemeta({ id: 'x', name: 'X' }, 'https://other/manifest.json')).toBe(false);
  });

  test('an untouched manifest counts as enabled', () => {
    expect(isCinemetaDisabled(original)).toBe(false);
  });

  test('disabling drops metadata, search and standard catalogs only', () => {
    const patched = disableCinemetaManifest(original);
    expect(patched.resources).toEqual(['catalog', 'addon_catalog']);
    expect(patched.catalogs).toEqual([
      { type: 'series', id: 'last-videos', extra: [{ name: 'lastVideosIds', isRequired: true }] },
      { type: 'series', id: 'calendar-videos', extra: [{ name: 'calendarVideosIds', isRequired: true }] },
    ]);
    expect(patched.name).toBe('Cinemeta');
    expect(patched.version).toBe('3.0.14');
    expect(isCinemetaDisabled(patched)).toBe(true);
  });

  test('patching twice changes nothing', () => {
    const once = disableCinemetaManifest(original);
    expect(disableCinemetaManifest(once)).toEqual(once);
  });

  test('handles object resources', () => {
    const patched = disableCinemetaManifest({
      id: 'com.linvo.cinemeta',
      resources: [{ name: 'catalog', types: ['movie'] }, { name: 'meta', types: ['movie'] }],
    });
    expect(patched.resources).toEqual([{ name: 'catalog', types: ['movie'] }]);
  });

  test('a partial patch still counts as disabled', () => {
    expect(isCinemetaDisabled({ resources: ['catalog'], catalogs: [] })).toBe(true);
    expect(isCinemetaDisabled({ resources: ['catalog', 'meta'], catalogs: [] })).toBe(false);
  });
});
