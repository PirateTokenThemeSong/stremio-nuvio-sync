import { addonKey, normalizeManifestUrl } from './addons.ts';
import type { Account, AddonEntry, Scope, ScopePlan, Snapshot } from './model.ts';

const progressKey = (e: { id: string; season?: number; episode?: number }) => `${e.id}|${e.season ?? -1}|${e.episode ?? -1}`;
const watchedKey = progressKey;

const sameAddons = (a: AddonEntry[], b: AddonEntry[]) =>
  a.length === b.length &&
  a.every(
    (x, i) =>
      addonKey(x.manifestUrl) === addonKey(b[i]!.manifestUrl) && (x.enabled ?? true) === (b[i]!.enabled ?? true),
  );

function collectionKey(value: unknown): string {
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const id = o.id ?? o.collection_id ?? o.name;
    if (id !== undefined && id !== null) return String(id);
  }
  return JSON.stringify(value);
}

/**
 * What the target is missing. With `mirror` on, anything the source doesn't have is removed too
 * (library and add-ons; Nuvio collections as well), so the target ends up as a copy.
 */
export function planWrites(
  source: Snapshot,
  target: Snapshot,
  scopes: Scope[],
  mirror: boolean,
  targetKind: Account['kind'],
  addonExclude: string[] = [],
): ScopePlan {
  const plan: ScopePlan = {
    libraryAdd: [],
    libraryRemove: [],
    watchedAdd: [],
    progressAdd: [],
    addons: null,
    collections: null,
  };

  if (scopes.includes('library')) {
    const have = new Set(target.library.map(e => e.id));
    plan.libraryAdd = source.library.filter(e => !have.has(e.id));
    if (mirror) {
      const wanted = new Set(source.library.map(e => e.id));
      plan.libraryRemove = target.library.filter(e => !wanted.has(e.id));
    }
  }

  if (scopes.includes('watched')) {
    const have = new Set(target.watched.map(watchedKey));
    plan.watchedAdd = source.watched.filter(e => !have.has(watchedKey(e)));
  }

  if (scopes.includes('progress')) {
    const have = new Map(target.progress.map(e => [progressKey(e), e]));
    plan.progressAdd = source.progress.filter(e => {
      const cur = have.get(progressKey(e));
      if (!cur) return true;
      // Source wins, but don't rewrite rows that already match.
      return Math.abs(cur.positionMs - e.positionMs) > 2000;
    });
  }

  if (scopes.includes('addons')) {
    const excluded = new Set(addonExclude.map(addonKey));
    const usable = source.addons
      .filter(a => !excluded.has(addonKey(a.manifestUrl)))
      .map(a => ({ ...a, manifestUrl: normalizeManifestUrl(a.manifestUrl) }));
    // Stremio has no "disabled" state: a switched-off Nuvio source add-on is installed as enabled
    // (the add-ons-to-sync checkboxes decide what gets copied), and the flag must be normalized so
    // the plan settles against what Stremio returns.
    const sourceAddons = targetKind === 'stremio' ? usable.map(a => ({ ...a, enabled: true })) : usable;
    let desired: AddonEntry[];
    if (mirror) {
      desired = sourceAddons;
      // Stremio refuses to remove its own protected add-ons; keep them so the list settles.
      if (targetKind === 'stremio') {
        const have = new Set(desired.map(a => addonKey(a.manifestUrl)));
        for (const a of target.addons) {
          if (a.protected && !have.has(addonKey(a.manifestUrl))) {
            desired.push(a);
            have.add(addonKey(a.manifestUrl));
          }
        }
      }
    } else {
      const have = new Set(sourceAddons.map(a => addonKey(a.manifestUrl)));
      // Excluded add-ons are dropped from the target as well, not just skipped.
      desired = sourceAddons.concat(
        target.addons.filter(a => !excluded.has(addonKey(a.manifestUrl)) && !have.has(addonKey(a.manifestUrl))),
      );
    }
    // A Nuvio profile's switched-off add-ons are never deleted by a sync: put them back as they are.
    if (targetKind === 'nuvio') {
      const have = new Set(desired.map(a => addonKey(a.manifestUrl)));
      for (const a of target.addons) {
        if (a.enabled === false && !have.has(addonKey(a.manifestUrl))) {
          desired.push(a);
          have.add(addonKey(a.manifestUrl));
        }
      }
    }
    // Full-replace APIs: only write when the list actually changes.
    plan.addons = sameAddons(desired, target.addons) ? null : desired;
  }

  if (scopes.includes('collections') && source.collections.length && targetKind === 'nuvio') {
    const desired = mirror
      ? source.collections
      : source.collections.concat(
          target.collections.filter(c => !new Set(source.collections.map(collectionKey)).has(collectionKey(c))),
        );
    plan.collections = JSON.stringify(desired) === JSON.stringify(target.collections) ? null : desired;
  }

  return plan;
}

