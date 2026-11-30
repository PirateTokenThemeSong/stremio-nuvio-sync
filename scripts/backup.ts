// Raw backups of a Stremio and a Nuvio account, before anything is written to them.
//
//   EMAIL=you@example.com PASSWORD=... bun scripts/backup.ts [outdir]
//
// Writes one JSON per app (plus one per Nuvio profile) with the exact rows the APIs returned,
// so a restore doesn't have to guess. Credentials are never written.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encrypt } from '../src/config.ts';
import type { Credential } from '../src/model.ts';
import { NuvioClient, nuvioLogin } from '../src/providers/nuvio.ts';
import { addonsGet, libraryGet, stremioLogin, stremioUser } from '../src/providers/stremio.ts';

const email = process.env.EMAIL;
const password = process.env.PASSWORD;
if (!email || !password) {
  console.error('usage: EMAIL=... PASSWORD=... bun scripts/backup.ts [outdir]');
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = process.argv[2] ?? join('backups', stamp);
mkdirSync(outDir, { recursive: true, mode: 0o700 });

const write = (name: string, data: unknown) => {
  writeFileSync(join(outDir, name), JSON.stringify(data, null, 2), { mode: 0o600 });
  console.log(`wrote ${join(outDir, name)}`);
};

// ---- Stremio ----

const stremio = await stremioLogin(email, password);
const stremioUserInfo = await stremioUser(stremio.authKey);
const stremioLibrary = await libraryGet(stremio.authKey);
const stremioAddons = await addonsGet(stremio.authKey);
write('stremio.json', {
  app: 'stremio',
  takenAt: new Date().toISOString(),
  user: { id: stremioUserInfo._id, email: stremioUserInfo.email },
  counts: { library: stremioLibrary.length, inLibrary: stremioLibrary.filter(i => !i.removed).length, addons: stremioAddons.length },
  library: stremioLibrary,
  addons: stremioAddons,
});
console.log(`stremio: ${stremioLibrary.length} datastore rows (${stremioLibrary.filter(i => !i.removed).length} in library), ${stremioAddons.length} add-ons`);

// ---- Nuvio ----

const login = await nuvioLogin(email, password);
const credential: Credential = {
  id: 'backup',
  kind: 'nuvio',
  email: login.email,
  userId: login.userId,
  secret: encrypt(JSON.stringify(login.session)),
  createdAt: Date.now(),
};
const client = new NuvioClient(credential);

for (const profile of login.profiles) {
  const library: unknown[] = [];
  for (let offset = 0; ; offset += 500) {
    const page = await client.rpc<unknown[]>('sync_pull_library', { p_profile_id: profile.index, p_limit: 500, p_offset: offset });
    library.push(...page);
    if (page.length < 500) break;
  }

  const watched: unknown[] = [];
  for (let page = 1; ; page++) {
    const batch = await client.rpc<unknown[]>('sync_pull_watched_items', {
      p_profile_id: profile.index,
      p_page: page,
      p_page_size: 900,
    });
    watched.push(...batch);
    if (batch.length < 900) break;
  }

  const progress = await client.rpc<unknown[]>('sync_pull_watch_progress', { p_profile_id: profile.index, p_limit: 10000 });
  const addons = await client.select<unknown[]>(
    `addons?select=*&profile_id=eq.${profile.index}&order=sort_order.asc`,
  );
  const collectionsRows = await client.rpc<{ collections_json?: unknown }[]>('sync_pull_collections', {
    p_profile_id: profile.index,
  });
  const collections = collectionsRows?.[0]?.collections_json ?? null;

  write(`nuvio-profile-${profile.index}.json`, {
    app: 'nuvio',
    takenAt: new Date().toISOString(),
    user: { id: login.userId, email: login.email },
    profile: { index: profile.index, name: profile.name, usesPrimaryAddons: profile.usesPrimaryAddons },
    profiles: login.profiles,
    counts: {
      library: library.length,
      watched: watched.length,
      progress: progress.length,
      addons: addons.length,
      collections: Array.isArray(collections) ? collections.length : 0,
    },
    library,
    watched,
    progress,
    addons,
    collections,
  });
  console.log(
    `nuvio ${profile.index} (${profile.name}): ${library.length} library, ${watched.length} watched, ${progress.length} progress, ${addons.length} add-ons, ${Array.isArray(collections) ? collections.length : 0} lists`,
  );
}

write('meta.json', {
  takenAt: new Date().toISOString(),
  email,
  stremio: { userId: stremioUserInfo._id },
  nuvio: { userId: login.userId, profiles: login.profiles },
});
console.log(`backup complete: ${outDir}`);
