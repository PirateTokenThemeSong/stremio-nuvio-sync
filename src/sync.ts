import { decrypt, HttpError, now } from './config.ts';
import { db, getAccount, getSync, markSyncRun, saveRun } from './db.ts';
import type { Account, Credential, RunReport, Scope, Snapshot, TargetReport } from './model.ts';
import { planWrites } from './plan.ts';
import { openNuvio, readNuvio, writeNuvio } from './providers/nuvio.ts';
import { readStremio, writeStremio } from './providers/stremio.ts';

const running = new Set<string>();

export const isRunning = (syncId: string) => running.has(syncId);

export function getStremioSecret(account: Account): { authKey: string } {
  const cred = db.query<Credential, [string]>('SELECT * FROM credentials WHERE id = ?').get(account.credentialId);
  if (!cred) throw new HttpError(400, 'account is missing its credentials');
  return JSON.parse(decrypt(cred.secret)) as { authKey: string; userId?: string };
}

async function readSide(account: Account, scopes: Scope[]): Promise<Snapshot> {
  if (account.kind === 'stremio') return readStremio(account, getStremioSecret(account), scopes);
  return readNuvio(account, openNuvio(account), scopes);
}

async function runTarget(
  target: Account,
  sourceSnap: Snapshot,
  scopes: Scope[],
  mirror: boolean,
  addonExclude: string[],
): Promise<TargetReport> {
  const started = now();
  const report: TargetReport = {
    targetId: target.id,
    label: target.label,
    ok: false,
    counts: {},
    removed: {},
    skipped: [],
    durationMs: 0,
  };
  try {
    const targetSnap = await readSide(target, scopes);
    const plan = planWrites(sourceSnap, targetSnap, scopes, mirror, target.kind, addonExclude);
    const result =
      target.kind === 'stremio'
        ? await writeStremio(target, getStremioSecret(target), plan)
        : await writeNuvio(target, openNuvio(target), plan);
    report.counts = result.counts;
    report.removed = result.removed;
    report.skipped = result.skipped.slice(0, 40);
    report.ok = true;
  } catch (e) {
    report.error = e instanceof Error ? e.message : String(e);
  }
  report.durationMs = now() - started;
  return report;
}

export async function runSync(syncId: string): Promise<RunReport> {
  const sync = getSync(syncId);
  if (!sync) throw new HttpError(404, 'sync not found');
  if (running.has(syncId)) throw new HttpError(409, 'this sync is already running');

  running.add(syncId);
  const startedAt = now();
  const report: RunReport = {
    id: crypto.randomUUID(),
    syncId,
    startedAt,
    finishedAt: startedAt,
    ok: false,
    targets: [],
  };

  try {
    const source = getAccount(sync.sourceId);
    if (!source) throw new Error('source account no longer exists');
    const scopes: Scope[] = sync.scopes.length ? sync.scopes : ['addons', 'library', 'progress', 'watched'];
    const sourceSnap = await readSide(source, scopes);
    for (const targetId of sync.targetIds) {
      const target = getAccount(targetId);
      if (!target) {
        report.targets.push({
          targetId,
          label: targetId,
          ok: false,
          counts: {},
          removed: {},
          skipped: [],
          error: 'target account no longer exists',
          durationMs: 0,
        });
        continue;
      }
      if (target.id === source.id) {
        report.targets.push({
          targetId,
          label: target.label,
          ok: false,
          counts: {},
          removed: {},
          skipped: [],
          error: 'source and target are the same account',
          durationMs: 0,
        });
        continue;
      }
      report.targets.push(await runTarget(target, sourceSnap, scopes, sync.mirror, sync.addonExclude));
    }
    report.ok = report.targets.length > 0 && report.targets.every(t => t.ok);
  } catch (e) {
    report.error = e instanceof Error ? e.message : String(e);
  } finally {
    report.finishedAt = now();
    saveRun(report);
    markSyncRun(syncId, report.finishedAt);
    running.delete(syncId);
  }

  return report;
}
