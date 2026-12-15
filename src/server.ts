import { existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { normalizeManifestUrl } from './addons.ts';
import { APP_PASSWORD, encrypt, hmac, HttpError, PORT, safeEqual } from './config.ts';
import {
  createAccount,
  createSync,
  db,
  deleteAccount,
  deleteSync,
  getAccount,
  getSync,
  latestRun,
  listAccounts,
  listRuns,
  listSyncs,
  updateAccountLabel,
  updateSync,
  upsertCredential,
} from './db.ts';
import { SCOPES } from './model.ts';
import type { Kind, Scope, SyncLink } from './model.ts';
import { forgetNuvioSession, nuvioLogin, openNuvio, readNuvio, rememberNuvioSession } from './providers/nuvio.ts';
import {
  readCinemetaState,
  readStremio,
  setCinemetaDisabled,
  stremioCheck,
  stremioLogin,
  StremioError,
} from './providers/stremio.ts';
import { getStremioSecret, isRunning, runSync } from './sync.ts';
import { startScheduler } from './scheduler.ts';

const PUBLIC_DIR = join(import.meta.dir, '..', 'public');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

// ---- session ----

const COOKIE = 's';
const SESSION_DAYS = 30;

function signSession(): string {
  const exp = Date.now() + SESSION_DAYS * 86_400_000;
  return `${exp}.${hmac(String(exp))}`;
}

function sessionValid(req: Request): boolean {
  if (!APP_PASSWORD) return true;
  const raw = req.headers.get('cookie') ?? '';
  const token = raw
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  if (!token) return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig || !safeEqual(sig, hmac(exp))) return false;
  return Number(exp) > Date.now();
}

const loginHeaders = () => ({
  'Set-Cookie': `${COOKIE}=${signSession()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}`,
});
const logoutHeaders = () => ({ 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });

// ---- validation ----

function str(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`);
  return value.trim().slice(0, max);
}

function parseScopes(value: unknown): Scope[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'scopes must be a list');
  const out = value.filter((s): s is Scope => typeof s === 'string' && (SCOPES as readonly string[]).includes(s));
  if (!out.length) throw new HttpError(400, 'pick at least one thing to sync');
  return [...new Set(out)];
}

function parseAddonExclude(value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'addonExclude must be a list');
  const urls = value
    .filter((v): v is string => typeof v === 'string')
    .map(v => normalizeManifestUrl(v))
    .filter(Boolean);
  return [...new Set(urls)].slice(0, 500);
}

function parseInterval(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 10_080) throw new HttpError(400, 'interval is out of range');
  return Math.round(n);
}

function parseTargets(value: unknown, sourceId: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'targets must be a list');
  const ids = [...new Set(value.filter((v): v is string => typeof v === 'string'))].filter(id => id !== sourceId);
  if (!ids.length) throw new HttpError(400, 'pick at least one target');
  for (const id of ids) if (!getAccount(id)) throw new HttpError(400, 'a target account no longer exists');
  return ids;
}

// ---- accounts ----

interface AccountBody {
  kind?: Kind;
  email?: string;
  password?: string;
  token?: string;
  profileIndexes?: number[];
  profiles?: NuvioProfileChoice[];
}

interface NuvioProfileChoice {
  index: number;
  name: string;
}

async function addAccount(body: AccountBody) {
  const kind = body.kind;
  if (kind !== 'stremio' && kind !== 'nuvio') throw new HttpError(400, 'kind must be stremio or nuvio');

  if (kind === 'stremio') {
    let authKey = typeof body.token === 'string' ? body.token.trim() : '';
    let email = body.email?.trim().toLowerCase() ?? '';
    let userId = '';
    if (!authKey) {
      email = str(body.email, 'email');
      const password = str(body.password, 'password', 500);
      const login = await stremioLogin(email, password);
      authKey = login.authKey;
      userId = login.userId;
      email = login.email;
    } else {
      const who = await stremioCheck(authKey);
      userId = who.userId;
      email = who.email;
    }
    const cred = upsertCredential({ kind, email, userId, secret: encrypt(JSON.stringify({ authKey })) });
    const account = createAccount({
      credentialId: cred.id,
      kind,
      label: email,
      profileIndex: 0,
      profileName: null,
    });
    return { account, created: true };
  }

  const email = str(body.email, 'email');
  const password = str(body.password, 'password', 500);
  const login = await nuvioLogin(email, password);

  if (!body.profileIndexes?.length && login.profiles.length > 1) {
    return {
      needsProfiles: true,
      email: login.email,
      profiles: login.profiles.map(p => ({ index: p.index, name: p.name, usesPrimaryAddons: p.usesPrimaryAddons })),
    };
  }

  const chosen = body.profileIndexes?.length
    ? login.profiles.filter(p => body.profileIndexes!.includes(p.index))
    : login.profiles.slice(0, 1);
  if (!chosen.length) throw new HttpError(400, 'that profile no longer exists on the account');

  const cred = upsertCredential({
    kind,
    email: login.email,
    userId: login.userId,
    secret: encrypt(JSON.stringify(login.session)),
  });
  const accounts = chosen.map(p =>
    createAccount({
      credentialId: cred.id,
      kind,
      label: login.profiles.length > 1 ? p.name : login.email,
      profileIndex: p.index,
      profileName: p.name,
      usesPrimaryAddons: p.usesPrimaryAddons,
    }),
  );
  rememberNuvioSession(cred.id, login.session);
  return { accounts, created: true };
}

function removeAccount(id: string) {
  const target = getAccount(id);
  if (!target) throw new HttpError(404, 'account not found');
  for (const sync of listSyncs()) {
    if (sync.sourceId === id) {
      deleteSync(sync.id);
      continue;
    }
    if (sync.targetIds.includes(id)) {
      const left = sync.targetIds.filter(t => t !== id);
      if (!left.length) deleteSync(sync.id);
      else updateSync(sync.id, { targetIds: left });
    }
  }
  deleteAccount(id);
  const remaining = db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM credentials WHERE id = ?').get(target.credentialId);
  if (!remaining?.n) forgetNuvioSession(target.credentialId);
}

// ---- syncs ----

function syncBody(body: Record<string, unknown>, existing?: SyncLink) {
  const sourceId = body.sourceId !== undefined ? str(body.sourceId, 'source') : existing?.sourceId;
  if (!sourceId || !getAccount(sourceId)) throw new HttpError(400, 'pick a source account');
  const targetIds = body.targetIds !== undefined ? parseTargets(body.targetIds, sourceId) : existing?.targetIds.filter(id => id !== sourceId) ?? [];
  const scopes = body.scopes !== undefined ? parseScopes(body.scopes) : existing?.scopes ?? ['addons', 'library', 'progress', 'watched'];
  const addonExclude = body.addonExclude !== undefined ? parseAddonExclude(body.addonExclude) : existing?.addonExclude ?? [];
  const mirror = body.mirror !== undefined ? !!body.mirror : existing?.mirror ?? false;
  const intervalMin = body.intervalMin !== undefined ? parseInterval(body.intervalMin) : existing?.intervalMin ?? 0;
  const enabled = body.enabled !== undefined ? !!body.enabled : existing?.enabled ?? true;
  if (!targetIds?.length) throw new HttpError(400, 'pick at least one target');
  return { sourceId, targetIds, scopes, addonExclude, mirror, intervalMin, enabled };
}

export function state() {
  const accounts = listAccounts();
  const syncs = listSyncs().map(s => {
    const last = latestRun(s.id);
    return {
      ...s,
      source: accounts.find(a => a.id === s.sourceId) ?? null,
      targets: s.targetIds.map(id => accounts.find(a => a.id === id) ?? { id, label: 'missing', kind: 'unknown' }),
      last,
      running: isRunning(s.id),
    };
  });
  return {
    authRequired: !!APP_PASSWORD,
    accounts,
    syncs,
    now: Date.now(),
  };
}

// ---- routes ----

async function api(req: Request, url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;

  if (path === '/api/state' && method === 'GET') {
    return json({ ...state(), authed: sessionValid(req) });
  }
  if (path === '/api/login' && method === 'POST') {
    if (!APP_PASSWORD) return json({ ok: true });
    const body = (await req.json().catch(() => ({}))) as { password?: string };
    if (!body.password || !safeEqual(body.password, APP_PASSWORD)) throw new HttpError(401, 'wrong password');
    return json({ ok: true }, 200, loginHeaders());
  }
  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, logoutHeaders());
  }
  if (path === '/api/health' && method === 'GET') {
    return json({ ok: true });
  }

  if (!sessionValid(req)) throw new HttpError(401, 'sign in first');

  if (path === '/api/accounts' && method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as AccountBody;
    const result = await addAccount(body);
    return json(result, 201);
  }
  const cinemetaMatch = /^\/api\/accounts\/([\w-]+)\/cinemeta$/.exec(path);
  if (cinemetaMatch && (method === 'GET' || method === 'POST')) {
    const account = getAccount(cinemetaMatch[1]!);
    if (!account) throw new HttpError(404, 'account not found');
    if (account.kind !== 'stremio') throw new HttpError(400, 'Cinemeta only exists on Stremio accounts');
    const secret = getStremioSecret(account);
    if (method === 'GET') return json(await readCinemetaState(secret));
    const body = (await req.json().catch(() => ({}))) as { disabled?: unknown };
    if (typeof body.disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false');
    return json(await setCinemetaDisabled(secret, body.disabled));
  }

  const accountAddonsMatch = /^\/api\/accounts\/([\w-]+)\/addons$/.exec(path);
  if (accountAddonsMatch && method === 'GET') {
    const account = getAccount(accountAddonsMatch[1]!);
    if (!account) throw new HttpError(404, 'account not found');
    const snapshot =
      account.kind === 'stremio'
        ? await readStremio(account, getStremioSecret(account), ['addons'])
        : await readNuvio(account, openNuvio(account), ['addons']);
    return json({ addons: snapshot.addons });
  }

  const accountMatch = /^\/api\/accounts\/([\w-]+)$/.exec(path);
  if (accountMatch) {
    const id = accountMatch[1]!;
    if (method === 'DELETE') {
      removeAccount(id);
      return json({ ok: true });
    }
    if (method === 'PATCH') {
      const body = (await req.json().catch(() => ({}))) as { label?: string };
      if (!body.label?.trim()) throw new HttpError(400, 'label is required');
      updateAccountLabel(id, body.label);
      return json({ ok: true });
    }
  }

  if (path === '/api/syncs' && method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const sync = createSync(syncBody(body));
    return json({ sync }, 201);
  }
  const syncMatch = /^\/api\/syncs\/([\w-]+)$/.exec(path);
  if (syncMatch) {
    const id = syncMatch[1]!;
    if (method === 'PATCH') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const existing = getSync(id);
      if (!existing) throw new HttpError(404, 'sync not found');
      return json({ sync: updateSync(id, syncBody(body, existing)) });
    }
    if (method === 'DELETE') {
      deleteSync(id);
      return json({ ok: true });
    }
    if (method === 'GET') {
      const sync = getSync(id);
      if (!sync) throw new HttpError(404, 'sync not found');
      return json({ sync, runs: listRuns(id) });
    }
  }

  const runMatch = /^\/api\/syncs\/([\w-]+)\/run$/.exec(path);
  if (runMatch && method === 'POST') {
    const id = runMatch[1]!;
    if (!getSync(id)) throw new HttpError(404, 'sync not found');
    return json(await runSync(id));
  }

  const runsMatch = /^\/api\/syncs\/([\w-]+)\/runs$/.exec(path);
  if (runsMatch && method === 'GET') {
    return json({ runs: listRuns(runsMatch[1]!) });
  }

  throw new HttpError(404, 'not found');
}

function staticFile(pathname: string): Response | undefined {
  const clean = pathname === '/' ? '/index.html' : pathname;
  if (clean.includes('..')) return undefined;
  const file = join(PUBLIC_DIR, clean);
  if (!existsSync(file) || !statSync(file).isFile()) return undefined;
  return new Response(Bun.file(file), {
    headers: {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': clean === '/index.html' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const server = Bun.serve({
  port: PORT,
  idleTimeout: 255,
  async fetch(req) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, url);
      return (
        staticFile(url.pathname) ??
        staticFile('/index.html') ??
        new Response('not found', { status: 404 })
      );
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof StremioError ? 400 : 500;
      const message = e instanceof Error ? e.message : 'unexpected error';
      if (status >= 500) console.error(e);
      if (url.pathname.startsWith('/api/')) return json({ error: message }, status);
      return new Response(message, { status });
    }
  },
});

startScheduler();
console.log(`stremio-nuvio-sync listening on http://localhost:${server.port}${APP_PASSWORD ? ' (password protected)' : ''}`);
