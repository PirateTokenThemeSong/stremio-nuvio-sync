import { describe, expect, test } from 'bun:test';
import { planWrites } from '../src/plan.ts';
import type { Snapshot } from '../src/model.ts';

const snap = (patch: Partial<Snapshot> = {}): Snapshot => ({
  library: [],
  watched: [],
  progress: [],
  addons: [],
  collections: [],
  ...patch,
});

const lib = (id: string, name = id) => ({ id, type: 'movie' as const, name });
const addon = (url: string, enabled = true) => ({ manifestUrl: url, name: url, enabled });

describe('planWrites', () => {
  test('adds what the target is missing, changes nothing else', () => {
    const source = snap({ library: [lib('tt1'), lib('tt2')] });
    const target = snap({ library: [lib('tt2'), lib('tt9')] });
    const plan = planWrites(source, target, ['library'], false, 'stremio');
    expect(plan.libraryAdd.map(e => e.id)).toEqual(['tt1']);
    expect(plan.libraryRemove).toEqual([]);
  });

  test('mirror removes library extras', () => {
    const source = snap({ library: [lib('tt1')] });
    const target = snap({ library: [lib('tt2')] });
    const plan = planWrites(source, target, ['library'], true, 'stremio');
    expect(plan.libraryRemove.map(e => e.id)).toEqual(['tt2']);
  });

  test('add-ons union keeps target extras, mirror drops them', () => {
    const source = snap({ addons: [addon('https://a/manifest.json'), addon('https://b/manifest.json', false)] });
    const target = snap({ addons: [addon('https://b/manifest.json'), addon('https://c/manifest.json')] });

    const union = planWrites(source, target, ['addons'], false, 'nuvio');
    expect(union.addons?.map(a => a.manifestUrl)).toEqual([
      'https://a/manifest.json',
      'https://b/manifest.json',
      'https://c/manifest.json',
    ]);
    expect(union.addons?.[1]?.enabled).toBe(false);

    const mirror = planWrites(source, target, ['addons'], true, 'nuvio');
    expect(mirror.addons?.map(a => a.manifestUrl)).toEqual(['https://a/manifest.json', 'https://b/manifest.json']);
  });

  test('identical add-on lists are not rewritten', () => {
    const source = snap({ addons: [addon('https://a/manifest.json')] });
    const target = snap({ addons: [addon('https://a/manifest.json/')] });
    expect(planWrites(source, target, ['addons'], true, 'nuvio').addons).toBeNull();
  });

  test('a disabled source add-on is installed enabled on Stremio and settles', () => {
    const source = snap({ addons: [addon('https://a/manifest.json', false), addon('https://b/manifest.json')] });
    const plan = planWrites(source, snap(), ['addons'], true, 'stremio');
    expect(plan.addons?.map(a => [a.manifestUrl, a.enabled])).toEqual([
      ['https://a/manifest.json', true],
      ['https://b/manifest.json', true],
    ]);
    const settled = planWrites(source, snap({ addons: plan.addons! }), ['addons'], true, 'stremio');
    expect(settled.addons).toBeNull();
  });

  test('a Nuvio target keeps its switched-off add-ons even under mirror', () => {
    const source = snap({ addons: [addon('https://a/manifest.json')] });
    const target = snap({ addons: [addon('https://off/manifest.json', false)] });
    const plan = planWrites(source, target, ['addons'], true, 'nuvio');
    expect(plan.addons?.map(a => [a.manifestUrl, a.enabled])).toEqual([
      ['https://a/manifest.json', true],
      ['https://off/manifest.json', false],
    ]);
    // and it settles
    const settled = planWrites(source, snap({ addons: plan.addons! }), ['addons'], true, 'nuvio');
    expect(settled.addons).toBeNull();
  });

  test('mirror keeps Stremio protected add-ons and settles', () => {
    const source = snap({ addons: [addon('https://a/manifest.json')] });
    const target = snap({ addons: [{ manifestUrl: 'https://c/manifest.json', protected: true }] });
    const plan = planWrites(source, target, ['addons'], true, 'stremio');
    expect(plan.addons?.map(a => a.manifestUrl)).toEqual(['https://a/manifest.json', 'https://c/manifest.json']);
    const settled = planWrites(source, snap({ addons: plan.addons! }), ['addons'], true, 'stremio');
    expect(settled.addons).toBeNull();
  });

  test('add-on urls compare without scheme or trailing slash', () => {
    const source = snap({ addons: [addon('stremio://addon.example/manifest.json'), addon('https://b/manifest.json')] });
    const target = snap({ addons: [addon('https://addon.example/manifest.json/')] });
    const plan = planWrites(source, target, ['addons'], true, 'stremio');
    expect(plan.addons).toHaveLength(2);
    expect(plan.addons?.[0]?.manifestUrl).toBe('https://addon.example/manifest.json');
  });

  test('excluded add-ons are not copied and are removed from the target', () => {
    const source = snap({ addons: [addon('https://a/manifest.json'), addon('https://b/manifest.json')] });
    const target = snap({ addons: [addon('https://b/manifest.json'), addon('https://c/manifest.json')] });

    const plan = planWrites(source, target, ['addons'], false, 'stremio', ['https://b/manifest.json']);
    expect(plan.addons?.map(a => a.manifestUrl)).toEqual(['https://a/manifest.json', 'https://c/manifest.json']);

    const kept = planWrites(source, target, ['addons'], false, 'stremio', []);
    expect(kept.addons?.map(a => a.manifestUrl)).toEqual([
      'https://a/manifest.json',
      'https://b/manifest.json',
      'https://c/manifest.json',
    ]);
  });

  test('excluding the only add-on asks for an empty list', () => {
    const source = snap({ addons: [addon('https://a/manifest.json')] });
    const target = snap({ addons: [addon('https://a/manifest.json')] });
    expect(planWrites(source, target, ['addons'], false, 'nuvio', ['https://a/manifest.json']).addons).toEqual([]);
  });

  test('progress copies only when the position actually differs', () => {
    const source = snap({
      progress: [
        { id: 'tt1', type: 'movie', positionMs: 100_000, durationMs: 200_000, updatedAt: '2024-01-01T00:00:00.000Z' },
        { id: 'tt2', type: 'movie', positionMs: 50_000, durationMs: 100_000, updatedAt: '2024-01-01T00:00:00.000Z' },
      ],
    });
    const target = snap({
      progress: [
        { id: 'tt1', type: 'movie', positionMs: 101_000, durationMs: 200_000, updatedAt: '2024-01-01T00:00:00.000Z' },
        { id: 'tt2', type: 'movie', positionMs: 10_000, durationMs: 100_000, updatedAt: '2024-01-01T00:00:00.000Z' },
      ],
    });
    const plan = planWrites(source, target, ['progress'], false, 'nuvio');
    expect(plan.progressAdd.map(p => p.id)).toEqual(['tt2']);
  });

  test('watched compares episode identity', () => {
    const source = snap({
      watched: [
        { id: 'tt1', type: 'series', season: 1, episode: 1, watchedAt: '2024-01-01T00:00:00.000Z' },
        { id: 'tt1', type: 'series', season: 1, episode: 2, watchedAt: '2024-01-02T00:00:00.000Z' },
      ],
    });
    const target = snap({
      watched: [{ id: 'tt1', type: 'series', season: 1, episode: 1, watchedAt: '2024-01-05T00:00:00.000Z' }],
    });
    const plan = planWrites(source, target, ['watched'], false, 'stremio');
    expect(plan.watchedAdd).toHaveLength(1);
    expect(plan.watchedAdd[0]?.episode).toBe(2);
  });

  test('collections only flow to Nuvio targets', () => {
    const source = snap({ collections: [{ id: 'a', name: 'A' }] });
    const target = snap({ collections: [{ id: 'b', name: 'B' }] });
    expect(planWrites(source, target, ['collections'], true, 'nuvio').collections).toHaveLength(1);
    expect(planWrites(source, target, ['collections'], true, 'stremio').collections).toBeNull();
  });

  test('scopes that were not picked stay untouched', () => {
    const source = snap({ library: [lib('tt1')], addons: [addon('https://a/manifest.json')] });
    const target = snap({ library: [lib('tt2')], addons: [addon('https://b/manifest.json')] });
    const plan = planWrites(source, target, ['library'], true, 'nuvio');
    expect(plan.addons).toBeNull();
  });
});
