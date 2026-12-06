import fs from 'node:fs';

const MAX_LOG_TAIL_BYTES = 1024 * 1024;
const DEFAULT_UNIT_REGEX = /^\s*(?:PASS|FAIL|✔|✖|ok\s+\d+|not ok\s+\d+)\s+/gm;

export function formatShortDuration(ms) {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
}

export function normalizeTaskDurationKey(title) {
  return String(title || '').trim().toLowerCase();
}

export function recordTaskDuration(state, task, nowMs = Date.now()) {
  if (!state || !task?.title) return;
  const startedMs = Date.parse(task.startedAt || task.createdAt || '');
  if (!Number.isFinite(startedMs)) return;
  const elapsedMs = nowMs - startedMs;
  if (elapsedMs < 1000 || elapsedMs > 12 * 3600_000) return;

  state.taskDurations = state.taskDurations || {};
  const key = normalizeTaskDurationKey(task.title);
  if (!key) return;
  const prev = state.taskDurations[key];
  if (prev && typeof prev.avgMs === 'number' && typeof prev.samples === 'number') {
    const samples = prev.samples + 1;
    state.taskDurations[key] = {
      avgMs: Math.round((prev.avgMs * prev.samples + elapsedMs) / samples),
      lastMs: elapsedMs,
      samples,
    };
  } else {
    state.taskDurations[key] = {
      avgMs: elapsedMs,
      lastMs: elapsedMs,
      samples: 1,
    };
  }
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 1) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function countCompletedUnitsInLog(logPath, customPattern) {
  if (!logPath || typeof logPath !== 'string' || !fs.existsSync(logPath)) return 0;
  try {
    const stat = fs.statSync(logPath);
    if (!stat.isFile() || stat.size === 0) return 0;
    const readSize = Math.min(stat.size, MAX_LOG_TAIL_BYTES);
    const startPos = Math.max(0, stat.size - readSize);
    const fd = fs.openSync(logPath, 'r');
    let text = '';
    try {
      const buf = Buffer.allocUnsafe(readSize);
      fs.readSync(fd, buf, 0, readSize, startPos);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }

    const regex = customPattern ? new RegExp(customPattern, 'gm') : DEFAULT_UNIT_REGEX;
    const matches = text.match(regex);
    return matches ? matches.length : 0;
  } catch {
    return 0;
  }
}

export function pollTaskWatchers(store, { nowMs = Date.now() } = {}) {
  const state = store.getState();
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const runningTasks = tasks.filter((t) => t.status === 'running');
  if (runningTasks.length === 0) {
    return { changed: false };
  }

  let changed = false;

  for (const task of runningTasks) {
    const before = JSON.stringify({
      progress: task.progress,
      outputSummary: task.outputSummary,
      liveUnits: task.liveUnits,
      liveEtaSeconds: task.liveEtaSeconds,
      watchState: task.watchState,
    });

    const startedMs =
      Date.parse(task.startedAt || task.updatedAt || task.createdAt || '') || nowMs;
    const elapsedMs = Math.max(0, nowMs - startedMs);

    if (task.watch?.logPath && Number(task.watch.total) > 0) {
      const total = Number(task.watch.total);
      const done = Math.min(total, countCompletedUnitsInLog(task.watch.logPath, task.watch.pattern));
      if (done > 0) {
        const pct = Math.max(5, Math.min(99, Math.round((done / total) * 100)));
        const etaMs = done < total ? Math.round((elapsedMs / done) * (total - done)) : 0;
        task.progress = Math.max(task.progress || 0, pct);
        task.liveUnits = { done, total };
        task.liveEtaSeconds = Math.round(etaMs / 1000);
        task.outputSummary = `${done}/${total} · ${etaMs > 0 ? `预计余 ${formatShortDuration(etaMs)}` : '即将完成'}`;
      }
    }

    if (task.watch?.pid) {
      const alive = isPidAlive(task.watch.pid);
      if (alive) {
        task.watchState = 'alive';
      } else if (task.watchState !== 'exited') {
        task.watchState = 'exited';
        task.liveEtaSeconds = 0;
        task.outputSummary = `后台进程已结束（耗时 ${formatShortDuration(elapsedMs)}），待汇总`;
        store.pushNotification({
          trackId: task.trackId,
          taskId: task.id,
          agentId: task.assignedAgentId,
          kind: 'task_done',
          title: `${task.title} 后台进程已结束`,
          message: task.outputSummary,
        });
      }
    }

    if (!task.liveUnits && task.watchState !== 'exited') {
      const hist = state.taskDurations?.[normalizeTaskDurationKey(task.title)];
      if (hist?.avgMs > 0) {
        const remMs = Math.max(0, hist.avgMs - elapsedMs);
        task.liveEtaSeconds = Math.round(remMs / 1000);
      }
    }

    const after = JSON.stringify({
      progress: task.progress,
      outputSummary: task.outputSummary,
      liveUnits: task.liveUnits,
      liveEtaSeconds: task.liveEtaSeconds,
      watchState: task.watchState,
    });

    if (before !== after) {
      changed = true;
    }
  }

  if (changed) {
    store.broadcastState();
  }

  return { changed };
}
