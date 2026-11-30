import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { DATA_DIR, now } from './config.ts';
import type { Account, Credential, RunReport, Scope, SyncLink } from './model.ts';

export const db = new Database(join(DATA_DIR, 'sync.db'), { create: true });
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS credentials (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  email       TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  secret      TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS credentials_kind_email ON credentials(kind, email);

CREATE TABLE IF NOT EXISTS accounts (
  id            TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  label         TEXT NOT NULL,
  profile_index INTEGER NOT NULL DEFAULT 0,
  profile_name  TEXT,
  uses_primary_addons INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_credential_profile ON accounts(credential_id, profile_index);

CREATE TABLE IF NOT EXISTS syncs (
  id           TEXT PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target_ids   TEXT NOT NULL,
  scopes       TEXT NOT NULL,
  addon_exclude TEXT NOT NULL DEFAULT '[]',
  mirror       INTEGER NOT NULL DEFAULT 0,
  interval_min INTEGER NOT NULL DEFAULT 0,
  enabled      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  last_run_at  INTEGER
);

CREATE TABLE IF NOT EXISTS runs (
  id         TEXT PRIMARY KEY,
  sync_id    TEXT NOT NULL REFERENCES syncs(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  ok         INTEGER NOT NULL,
  report     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_sync_started ON runs(sync_id, started_at DESC);
`);

const uid = () => crypto.randomUUID();

const syncColumns = db.query<{ name: string }, []>('PRAGMA table_info(syncs)').all();
if (!syncColumns.some(c => c.name === 'addon_exclude')) {
  db.exec("ALTER TABLE syncs ADD COLUMN addon_exclude TEXT NOT NULL DEFAULT '[]'");
}

// Older databases predate per-profile add-on sharing.
const accountColumns = db.query<{ name: string }, []>('PRAGMA table_info(accounts)').all();
if (!accountColumns.some(c => c.name === 'uses_primary_addons')) {
  db.exec('ALTER TABLE accounts ADD COLUMN uses_primary_addons INTEGER NOT NULL DEFAULT 0');
}

interface AccountRow {
  id: string;
  credential_id: string;
  kind: Account['kind'];
  label: string;
  profile_index: number;
  profile_name: string | null;
  uses_primary_addons: number;
  created_at: number;
  email: string;
}

const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  credentialId: r.credential_id,
  kind: r.kind,
  label: r.label,
  email: r.email,
  profileIndex: r.profile_index,
  profileName: r.profile_name,
  usesPrimaryAddons: !!r.uses_primary_addons,
  createdAt: r.created_at,
});

export function listAccounts(): Account[] {
  const rows = db
    .query<AccountRow, []>(
      `SELECT a.*, c.email FROM accounts a JOIN credentials c ON c.id = a.credential_id
       ORDER BY a.kind, lower(c.email), a.profile_index`,
    )
    .all();
  return rows.map(toAccount);
}

export function getAccount(id: string): Account | undefined {
  const row = db
    .query<AccountRow, [string]>(
      `SELECT a.*, c.email FROM accounts a JOIN credentials c ON c.id = a.credential_id WHERE a.id = ?`,
    )
    .get(id);
  return row ? toAccount(row) : undefined;
}

export function getCredential(id: string): Credential | undefined {
  return db.query<Credential, [string]>('SELECT * FROM credentials WHERE id = ?').get(id) ?? undefined;
}

export function findCredential(kind: string, email: string): Credential | undefined {
  return (
    db
      .query<Credential, [string, string]>('SELECT * FROM credentials WHERE kind = ? AND lower(email) = lower(?)')
      .get(kind, email) ?? undefined
  );
}

export function upsertCredential(input: {
  kind: Credential['kind'];
  email: string;
  userId: string;
  secret: string;
}): Credential {
  const existing = findCredential(input.kind, input.email);
  if (existing) {
    db.run('UPDATE credentials SET secret = ?, user_id = ? WHERE id = ?', [input.secret, input.userId, existing.id]);
    return { ...existing, secret: input.secret, userId: input.userId };
  }
  const cred: Credential = { id: uid(), createdAt: now(), ...input };
  db.run('INSERT INTO credentials (id, kind, email, user_id, secret, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    cred.id,
    cred.kind,
    cred.email,
    cred.userId,
    cred.secret,
    cred.createdAt,
  ]);
  return cred;
}

export function updateCredentialSecret(id: string, secret: string): void {
  db.run('UPDATE credentials SET secret = ? WHERE id = ?', [secret, id]);
}

export function createAccount(input: {
  credentialId: string;
  kind: Account['kind'];
  label: string;
  profileIndex: number;
  profileName: string | null;
  usesPrimaryAddons?: boolean;
}): Account {
  const existing = db
    .query<AccountRow, [string, number]>(
      `SELECT a.*, c.email FROM accounts a JOIN credentials c ON c.id = a.credential_id
       WHERE a.credential_id = ? AND a.profile_index = ?`,
    )
    .get(input.credentialId, input.profileIndex);
  if (existing) {
    db.run('UPDATE accounts SET uses_primary_addons = ?, profile_name = ? WHERE id = ?', [
      input.usesPrimaryAddons ? 1 : 0,
      input.profileName,
      existing.id,
    ]);
    return getAccount(existing.id)!;
  }

  const id = uid();
  db.run(
    'INSERT INTO accounts (id, credential_id, kind, label, profile_index, profile_name, uses_primary_addons, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      input.credentialId,
      input.kind,
      input.label,
      input.profileIndex,
      input.profileName,
      input.usesPrimaryAddons ? 1 : 0,
      now(),
    ],
  );
  return getAccount(id)!;
}

export function updateAccountLabel(id: string, label: string): void {
  db.run('UPDATE accounts SET label = ? WHERE id = ?', [label.trim().slice(0, 40) || 'Account', id]);
}

export function deleteAccount(id: string): void {
  const acct = getAccount(id);
  if (!acct) return;
  db.run('DELETE FROM accounts WHERE id = ?', [id]);
  const left = db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM accounts WHERE credential_id = ?').get(acct.credentialId);
  if (!left?.n) db.run('DELETE FROM credentials WHERE id = ?', [acct.credentialId]);
}

interface SyncRow {
  id: string;
  source_id: string;
  target_ids: string;
  scopes: string;
  addon_exclude: string;
  mirror: number;
  interval_min: number;
  enabled: number;
  created_at: number;
  last_run_at: number | null;
}

const toSync = (r: SyncRow): SyncLink => ({
  id: r.id,
  sourceId: r.source_id,
  targetIds: JSON.parse(r.target_ids) as string[],
  scopes: JSON.parse(r.scopes) as Scope[],
  addonExclude: JSON.parse(r.addon_exclude || '[]') as string[],
  mirror: !!r.mirror,
  intervalMin: r.interval_min,
  enabled: !!r.enabled,
  createdAt: r.created_at,
  lastRunAt: r.last_run_at,
});

export function listSyncs(): SyncLink[] {
  return db.query<SyncRow, []>('SELECT * FROM syncs ORDER BY created_at').all().map(toSync);
}

export function getSync(id: string): SyncLink | undefined {
  const row = db.query<SyncRow, [string]>('SELECT * FROM syncs WHERE id = ?').get(id);
  return row ? toSync(row) : undefined;
}

export function createSync(input: Omit<SyncLink, 'id' | 'createdAt' | 'lastRunAt'>): SyncLink {
  const id = uid();
  db.run(
    'INSERT INTO syncs (id, source_id, target_ids, scopes, addon_exclude, mirror, interval_min, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      input.sourceId,
      JSON.stringify(input.targetIds),
      JSON.stringify(input.scopes),
      JSON.stringify(input.addonExclude),
      input.mirror ? 1 : 0,
      input.intervalMin,
      input.enabled ? 1 : 0,
      now(),
    ],
  );
  return getSync(id)!;
}

export function updateSync(
  id: string,
  patch: Partial<Pick<SyncLink, 'sourceId' | 'targetIds' | 'scopes' | 'addonExclude' | 'mirror' | 'intervalMin' | 'enabled'>>,
): SyncLink | undefined {
  const cur = getSync(id);
  if (!cur) return undefined;
  const next = { ...cur, ...patch };
  db.run('UPDATE syncs SET source_id = ?, target_ids = ?, scopes = ?, addon_exclude = ?, mirror = ?, interval_min = ?, enabled = ? WHERE id = ?', [
    next.sourceId,
    JSON.stringify(next.targetIds),
    JSON.stringify(next.scopes),
    JSON.stringify(next.addonExclude),
    next.mirror ? 1 : 0,
    next.intervalMin,
    next.enabled ? 1 : 0,
    id,
  ]);
  return getSync(id);
}

export function deleteSync(id: string): void {
  db.run('DELETE FROM syncs WHERE id = ?', [id]);
}

export function markSyncRun(id: string, at: number): void {
  db.run('UPDATE syncs SET last_run_at = ? WHERE id = ?', [at, id]);
}

export function saveRun(report: RunReport): void {
  db.run('INSERT INTO runs (id, sync_id, started_at, finished_at, ok, report) VALUES (?, ?, ?, ?, ?, ?)', [
    report.id,
    report.syncId,
    report.startedAt,
    report.finishedAt,
    report.ok ? 1 : 0,
    JSON.stringify(report),
  ]);
  db.run(
    'DELETE FROM runs WHERE sync_id = ? AND id NOT IN (SELECT id FROM runs WHERE sync_id = ? ORDER BY started_at DESC LIMIT 30)',
    [report.syncId, report.syncId],
  );
}

export function listRuns(syncId: string, limit = 10): RunReport[] {
  return db
    .query<{ report: string }, [string, number]>('SELECT report FROM runs WHERE sync_id = ? ORDER BY started_at DESC LIMIT ?')
    .all(syncId, limit)
    .map(r => JSON.parse(r.report) as RunReport);
}

export function latestRun(syncId: string): RunReport | undefined {
  return listRuns(syncId, 1)[0];
}
