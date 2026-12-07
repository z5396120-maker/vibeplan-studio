import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nowIso, uid } from './store.mjs';
import { isPidAlive } from './task-watcher.mjs';

const MAX_TAIL_BYTES = 512 * 1024;

function readTailText(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) return '';
  const size = Math.min(stat.size, MAX_TAIL_BYTES);
  const start = Math.max(0, stat.size - size);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(size);
    fs.readSync(fd, buf, 0, size, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function extractConclusionMessagesFromClaudeJsonl(jsonlPath, maxMessages = 16) {
  let raw = '';
  try {
    raw = readTailText(jsonlPath);
  } catch {
    return [];
  }
  if (!raw) return [];

  const items = [];
  const assistantById = new Map();
  const lines = raw.split('\n');

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) continue;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const msg = entry?.message;
    if (!msg || !msg.role) continue;
    const ts = entry.timestamp || nowIso();

    if (msg.role === 'user') {
      let text = '';
      if (typeof msg.content === 'string') {
        text = msg.content.trim();
      } else if (Array.isArray(msg.content)) {
        text = msg.content
          .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join('\n');
      }
      if (!text) continue;
      if (/^<(command-|system-|local-command)/i.test(text)) continue;

      items.push({
        externalId: `claude-u:${entry.uuid || idx}`,
        role: 'user',
        content: text.slice(0, 800),
        timestamp: ts,
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      // Skip intermediate tool-calling turns; keep conclusion-only text turns
      if (blocks.some((b) => b?.type === 'tool_use')) continue;

      const text = blocks
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text.trim())
        .filter(Boolean)
        .join('\n');
      if (!text) continue;

      const key = msg.id ? String(msg.id) : String(entry.uuid || idx);
      const extId = `claude-a:${key}`;
      const existing = assistantById.get(extId);
      if (!existing) {
        const rec = {
          externalId: extId,
          role: 'master',
          kind: 'brief',
          content: text.slice(0, 1200),
          timestamp: ts,
        };
        assistantById.set(extId, rec);
        items.push(rec);
      } else if (text.length >= existing.content.length) {
        existing.content = text.slice(0, 1200);
        existing.timestamp = ts;
      }
    }
  }

  return items.slice(-maxMessages);
}

function findJsonlForSession(projectsDir, sessionId) {
  if (!projectsDir || !sessionId || !fs.existsSync(projectsDir)) return null;
  const targetName = `${sessionId}.jsonl`;
  const stack = [projectsDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name === targetName) {
        return full;
      }
    }
  }
  return null;
}

export function findActiveClaudeSession({
  sessionsDir = path.join(os.homedir(), '.claude', 'sessions'),
  projectsDir = path.join(os.homedir(), '.claude', 'projects'),
} = {}) {
  if (!sessionsDir || !fs.existsSync(sessionsDir)) return null;

  let entries;
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = [];
  const nowMs = Date.now();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(sessionsDir, entry.name), 'utf8'));
      if (!parsed?.sessionId) continue;
      const updatedAtMs = Number(parsed.updatedAt || parsed.startedAt || 0);
      const alive = isPidAlive(parsed.pid);
      if (!alive && nowMs - updatedAtMs > 24 * 3600_000) continue;
      candidates.push({
        provider: 'claude',
        sessionId: String(parsed.sessionId),
        cwd: typeof parsed.cwd === 'string' ? parsed.cwd : undefined,
        name: typeof parsed.name === 'string' ? parsed.name : undefined,
        status: typeof parsed.status === 'string' ? parsed.status : 'idle',
        updatedAtMs,
        alive,
      });
    } catch {
      // Ignore malformed session metadata
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  const best = candidates[0];
  const jsonlPath = findJsonlForSession(projectsDir, best.sessionId);
  return {
    provider: best.provider,
    sessionId: best.sessionId,
    cwd: best.cwd,
    name: best.name,
    status: best.status,
    updatedAt: best.updatedAtMs ? new Date(best.updatedAtMs).toISOString() : nowIso(),
    jsonlPath,
  };
}

export function syncHarnessSessionIntoStore(store, options = {}) {
  const session = findActiveClaudeSession(options);
  if (!session) {
    return { synced: false, changed: false };
  }

  const state = store.getState();
  const prevSessionJson = JSON.stringify(state.harnessSession || null);
  const nextSession = {
    provider: session.provider,
    sessionId: session.sessionId,
    cwd: session.cwd,
    name: session.name,
    status: session.status,
    updatedAt: session.updatedAt,
  };
  let changed = prevSessionJson !== JSON.stringify(nextSession);
  state.harnessSession = nextSession;

  if (session.jsonlPath) {
    const extracted = extractConclusionMessagesFromClaudeJsonl(session.jsonlPath, 16);
    state.masterMessages = state.masterMessages || [];
    const existingExtIds = new Set(
      state.masterMessages.map((m) => m.externalId).filter(Boolean)
    );

    for (const item of extracted) {
      if (existingExtIds.has(item.externalId)) continue;
      const itemMs = Date.parse(item.timestamp || '') || Date.now();
      const dupRecent = state.masterMessages.some(
        (m) =>
          m.role === item.role &&
          m.content.trim() === item.content.trim() &&
          Math.abs((Date.parse(m.timestamp || '') || 0) - itemMs) <= 120_000
      );
      if (dupRecent) continue;

      state.masterMessages.push({
        id: uid('msg'),
        externalId: item.externalId,
        source: 'harness-sync',
        role: item.role,
        kind: item.kind,
        content: item.content,
        timestamp: item.timestamp,
      });
      existingExtIds.add(item.externalId);
      changed = true;
    }

    if (state.masterMessages.length > 80) {
      state.masterMessages = state.masterMessages.slice(-80);
    }
  }

  if (changed) {
    store.broadcastState();
  }
  return { synced: true, changed, harnessSession: state.harnessSession };
}

function findClaudeBin() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const localBin = path.join(os.homedir(), '.local', 'bin');
  if (!dirs.includes(localBin)) dirs.unshift(localBin);
  for (const dir of dirs) {
    const full = path.join(dir, 'claude');
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      // Not found
    }
  }
  return null;
}

export async function forwardChatToClaudeSession(harnessSession, message, options = {}) {
  if (!harnessSession?.sessionId || process.env.VIBEPLAN_DISABLE_WAKE === '1') {
    return { mode: 'unavailable' };
  }

  const live = findActiveClaudeSession(options);
  if (live && live.sessionId === harnessSession.sessionId && live.status !== 'idle') {
    return {
      mode: 'busy',
      reason: '主控 Claude Code 正在执行中，消息已转入通信总线防冲突',
    };
  }

  const claudeBin = findClaudeBin();
  if (!claudeBin) {
    return { mode: 'unavailable' };
  }

  const safeCwd =
    harnessSession.cwd &&
    fs.existsSync(harnessSession.cwd) &&
    fs.statSync(harnessSession.cwd).isDirectory()
      ? harnessSession.cwd
      : process.cwd();

  return await new Promise((resolve) => {
    execFile(
      claudeBin,
      [
        '--resume',
        harnessSession.sessionId,
        '-p',
        message,
        '--append-system-prompt',
        '若是新功能或新任务且需求尚未完全明确：先用通俗语言复述用户想要的效果，再把不明确的地方挨个追问确认，全部明确后再开始动手；进入执行阶段后只输出最终结论（改动文件、量化验证数据或明确阻塞），严禁输出中间思考、寒暄或过程复述。',
      ],
      {
        cwd: safeCwd,
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            mode: 'failed',
            error: String(stderr || err.message || err).trim().slice(0, 300),
          });
          return;
        }
        resolve({
          mode: 'resumed',
          reply: String(stdout || '').trim().slice(0, 2000),
        });
      }
    );
  });
}
