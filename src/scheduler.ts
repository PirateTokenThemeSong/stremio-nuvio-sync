import { listSyncs } from './db.ts';
import { isRunning, runSync } from './sync.ts';

const TICK_MS = 30_000;
let timer: ReturnType<typeof setInterval> | undefined;

async function tick(): Promise<void> {
  for (const sync of listSyncs()) {
    if (!sync.enabled || sync.intervalMin <= 0 || isRunning(sync.id)) continue;
    const due = !sync.lastRunAt || Date.now() - sync.lastRunAt >= sync.intervalMin * 60_000;
    if (!due) continue;
    runSync(sync.id).catch(e => console.error('[scheduler]', sync.id, e));
  }
}

export function startScheduler(): void {
  timer ??= setInterval(() => void tick(), TICK_MS);
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
