import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uid, nowIso } from './store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALLOWED_BUS_KINDS = new Set(['chat', 'handoff', 'review', 'reply', 'wake']);
const MAX_BUS_MESSAGES = 200;

export function getPeersFilePath() {
  return process.env.VIBEPLAN_PEERS_FILE
    ? path.resolve(process.env.VIBEPLAN_PEERS_FILE)
    : path.resolve(__dirname, '../data/peers.json');
}

function expandEnvValue(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key) => process.env[key] || '');
}

export function loadCustomPeers() {
  const peersPath = getPeersFilePath();
  if (!fs.existsSync(peersPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(peersPath, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.peers) ? parsed.peers : [];
    return list
      .filter((p) => p && typeof p.name === 'string' && p.name.trim())
      .map((p) => ({
        name: normalizePeer(p.name),
        type: p.type === 'openai' || p.type === 'ollama' || p.type === 'cli' ? p.type : 'ollama',
        command: typeof p.command === 'string' ? p.command.trim() : undefined,
        args: Array.isArray(p.args) ? p.args.map((a) => String(a)) : undefined,
        baseUrl:
          typeof p.baseUrl === 'string' && p.baseUrl.trim()
            ? p.baseUrl.trim()
            : p.type === 'ollama'
            ? 'http://127.0.0.1:11434/v1'
            : undefined,
        model: typeof p.model === 'string' ? p.model.trim() : undefined,
        apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : undefined,
      }));
  } catch {
    return [];
  }
}

export function saveCustomPeers(peersArray) {
  if (!Array.isArray(peersArray)) {
    throw new Error('peers 必须为数组');
  }
  const normalized = peersArray
    .filter((p) => p && typeof p.name === 'string' && p.name.trim())
    .map((p) => ({
      name: normalizePeer(p.name),
      type: p.type === 'openai' || p.type === 'ollama' || p.type === 'cli' ? p.type : 'ollama',
      ...(p.command ? { command: String(p.command).trim() } : {}),
      ...(Array.isArray(p.args) ? { args: p.args.map((a) => String(a)) } : {}),
      ...(p.baseUrl ? { baseUrl: String(p.baseUrl).trim() } : {}),
      ...(p.model ? { model: String(p.model).trim() } : {}),
      ...(p.apiKey ? { apiKey: String(p.apiKey).trim() } : {}),
    }));
  const target = getPeersFilePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ peers: normalized }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  return normalized;
}

export function normalizePeer(name) {
  const clean = String(name || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  if (!clean) return '';
  if (/^(claude|fable|sonnet|opus)/.test(clean)) return 'claude';
  if (/^(codex|gpt|openai)/.test(clean)) return 'codex';
  if (/^(gemini|antigravity|agy)/.test(clean)) return 'gemini';
  if (/^(all|\*|broadcast)$/.test(clean)) return 'all';
  if (/^(human|user|我)$/.test(clean)) return 'human';
  return clean;
}

function findExecutable(candidates, extraPaths = []) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const localBin = path.join(os.homedir(), '.local', 'bin');
  if (!pathDirs.includes(localBin)) {
    pathDirs.unshift(localBin);
  }

  for (const name of candidates) {
    for (const dir of pathDirs) {
      const fullPath = path.join(dir, name);
      try {
        fs.accessSync(fullPath, fs.constants.X_OK);
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) return fullPath;
      } catch {
        // Not found or not executable
      }
    }
  }

  for (const absPath of extraPaths) {
    try {
      fs.accessSync(absPath, fs.constants.X_OK);
      const stat = fs.statSync(absPath);
      if (stat.isFile()) return absPath;
    } catch {
      // Not found or not executable
    }
  }
  return null;
}

export function getBusCapabilities() {
  const claudeBin = findExecutable(['claude']);
  const geminiBin = findExecutable(['agy', 'gemini']);
  const codexBin = findExecutable(['codex'], [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ]);

  const caps = {
    claude: {
      installed: Boolean(claudeBin),
      bin: claudeBin,
      mode: claudeBin ? 'bus+wake' : 'bus-only',
    },
    gemini: {
      installed: Boolean(geminiBin),
      bin: geminiBin,
      mode: geminiBin ? 'bus+wake' : 'bus-only',
    },
    codex: {
      installed: Boolean(codexBin),
      bin: codexBin,
      mode: codexBin ? 'bus+wake' : 'bus-only',
    },
  };

  for (const peer of loadCustomPeers()) {
    if (peer.type === 'openai' || peer.type === 'ollama') {
      const hasUrl = Boolean(peer.baseUrl);
      caps[peer.name] = {
        installed: hasUrl,
        bin: peer.baseUrl || null,
        mode: hasUrl ? 'bus+wake' : 'bus-only',
        type: peer.type,
        model: peer.model,
      };
    } else if (peer.type === 'cli') {
      const resolved = peer.command ? findExecutable([peer.command]) : null;
      caps[peer.name] = {
        installed: Boolean(resolved),
        bin: resolved,
        mode: resolved ? 'bus+wake' : 'bus-only',
        type: 'cli',
      };
    }
  }

  return caps;
}

function buildWakeArgs(peer, binPath, prompt) {
  if (peer === 'codex') {
    return ['exec', prompt];
  }
  // claude, agy, gemini all support -p <prompt>
  return ['-p', prompt];
}

export async function sendBusMessage(store, payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Bus 消息载荷必须为 JSON 对象');
  }
  const from = normalizePeer(payload.from);
  const to = normalizePeer(payload.to);
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';

  if (!from) throw new Error('from 不能为空');
  if (!to) throw new Error('to 不能为空');
  if (!content) throw new Error('content 不能为空');
  if (content.length > 8000) throw new Error('content 不能超过 8000 字符');

  const kind = ALLOWED_BUS_KINDS.has(payload.kind) ? payload.kind : 'chat';
  const wantWake = Boolean(payload.wake);
  const state = store.getState();
  state.agentMessages = state.agentMessages || [];

  const msg = {
    id: uid('bus'),
    from,
    to,
    content,
    kind,
    replyToId: typeof payload.replyToId === 'string' ? payload.replyToId : undefined,
    trackId: typeof payload.trackId === 'string' ? payload.trackId : undefined,
    cwd: typeof payload.cwd === 'string' && payload.cwd.trim() ? payload.cwd.trim() : undefined,
    readBy: [from],
    wakeStatus: wantWake ? 'dispatched' : 'none',
    createdAt: nowIso(),
  };

  state.agentMessages.push(msg);
  if (state.agentMessages.length > MAX_BUS_MESSAGES) {
    state.agentMessages = state.agentMessages.slice(-MAX_BUS_MESSAGES);
  }

  if ((kind === 'handoff' || kind === 'review') && payload.pushToast !== false) {
    store.pushNotification({
      trackId: msg.trackId || state.tracks?.[0]?.id || 'bus',
      agentId: state.agents?.[0]?.id || 'agent-master',
      kind: kind === 'review' ? 'review_ready' : 'needs_input',
      title: `${from} → ${to} (${kind})`,
      message: content.slice(0, 100),
    });
  }

  store.broadcastState();

  if (!wantWake) {
    return { ok: true, message: msg, wakeStatus: msg.wakeStatus };
  }

  if (to === 'all' || to === 'human') {
    msg.wakeStatus = 'unavailable';
    msg.wakeOutput = `目标 ${to} 不支持 CLI 唤醒，消息已入队`;
    store.broadcastState();
    return { ok: true, message: msg, wakeStatus: msg.wakeStatus };
  }

  const caps = getBusCapabilities();
  const cap = caps[to];
  const customPeer = loadCustomPeers().find((p) => p.name === to);
  const disableCliWake = process.env.VIBEPLAN_DISABLE_WAKE === '1';

  if (!cap?.installed || (disableCliWake && (!customPeer || customPeer.type === 'cli'))) {
    msg.wakeStatus = 'unavailable';
    msg.wakeOutput = `${to} 未检测到独立 CLI，消息已入队，请在对应会话读取收件箱`;
    store.broadcastState();
    return { ok: true, message: msg, wakeStatus: msg.wakeStatus };
  }

  const safeCwd =
    msg.cwd && fs.existsSync(msg.cwd) && fs.statSync(msg.cwd).isDirectory()
      ? msg.cwd
      : process.cwd();
  const prompt = `[VibePlan Bus from @${from} · kind=${kind}] 请直接针对以下协作消息给出精简结论（只输出关键结果，不要过程废话）：\n\n${content}`;

  const appendReply = (out) => {
    msg.wakeStatus = 'completed';
    msg.wakeOutput = out.slice(0, 600);
    let replyMsg = null;
    if (out) {
      replyMsg = {
        id: uid('bus'),
        from: to,
        to: from,
        content: out.slice(0, 4000),
        kind: 'reply',
        replyToId: msg.id,
        trackId: msg.trackId,
        readBy: [to],
        wakeStatus: 'none',
        createdAt: nowIso(),
      };
      state.agentMessages.push(replyMsg);
      if (state.agentMessages.length > MAX_BUS_MESSAGES) {
        state.agentMessages = state.agentMessages.slice(-MAX_BUS_MESSAGES);
      }
    }
    store.broadcastState();
    return { reply: replyMsg };
  };

  let wakePromise;
  if (customPeer && (customPeer.type === 'openai' || customPeer.type === 'ollama')) {
    const endpoint = `${customPeer.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const apiKey = expandEnvValue(customPeer.apiKey || '');
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    wakePromise = fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: customPeer.model || 'local-model',
        temperature: 0.3,
        messages: [{ role: 'user', content: prompt }],
      }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const out = String(data?.choices?.[0]?.message?.content || '').trim();
        return appendReply(out);
      })
      .catch((err) => {
        msg.wakeStatus = 'failed';
        msg.wakeOutput = String(err?.message || err).trim().slice(0, 300);
        store.broadcastState();
        return { reply: null };
      })
      .finally(() => clearTimeout(timer));
  } else {
    const args =
      customPeer?.type === 'cli'
        ? (() => {
            const tpl = customPeer.args || [];
            const hasPlaceholder = tpl.some((a) => a.includes('{{prompt}}'));
            const mapped = tpl.map((a) => a.replace(/\{\{prompt\}\}/g, prompt));
            return hasPlaceholder ? mapped : [...mapped, prompt];
          })()
        : buildWakeArgs(to, cap.bin, prompt);

    wakePromise = new Promise((resolve) => {
      execFile(
        cap.bin,
        args,
        {
          cwd: safeCwd,
          timeout: 90_000,
          maxBuffer: 1024 * 1024,
        },
        (err, stdout, stderr) => {
          if (err) {
            msg.wakeStatus = 'failed';
            msg.wakeOutput = String(stderr || err.message || err).trim().slice(0, 300);
            store.broadcastState();
            resolve({ reply: null });
            return;
          }
          resolve(appendReply(String(stdout || '').trim()));
        }
      );
    });
  }

  const waitSeconds = Math.max(0, Math.min(60, Number(payload.waitSeconds) || 0));
  if (waitSeconds > 0) {
    const raced = await Promise.race([
      wakePromise,
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), waitSeconds * 1000)),
    ]);
    if (!raced?.timedOut) {
      return {
        ok: true,
        message: msg,
        wakeStatus: msg.wakeStatus,
        ...(raced.reply ? { reply: raced.reply } : {}),
      };
    }
  }

  return { ok: true, message: msg, wakeStatus: msg.wakeStatus };
}

export function readBusInbox(store, { peer, unreadOnly = true, markRead = true, limit = 20, sinceId } = {}) {
  const p = normalizePeer(peer || 'all') || 'all';
  const state = store.getState();
  const all = Array.isArray(state.agentMessages) ? state.agentMessages : [];

  let sliced = all;
  if (sinceId) {
    const idx = all.findIndex((m) => m.id === sinceId);
    if (idx >= 0) {
      sliced = all.slice(idx + 1);
    }
  }

  const filtered = sliced.filter((m) => {
    if (p !== 'all') {
      const addressedToPeer = m.to === p || m.to === 'all';
      if (!addressedToPeer || m.from === p) return false;
      if (unreadOnly && Array.isArray(m.readBy) && m.readBy.includes(p)) {
        return false;
      }
    }
    return true;
  });

  const maxItems = Math.max(1, Math.min(100, Number(limit) || 20));
  const matched = filtered.slice(-maxItems);

  if (markRead && p !== 'all' && matched.length > 0) {
    for (const m of matched) {
      m.readBy = Array.isArray(m.readBy) ? m.readBy : [];
      if (!m.readBy.includes(p)) {
        m.readBy.push(p);
      }
    }
    store.broadcastState();
  }

  return {
    peer: p,
    count: matched.length,
    messages: matched,
  };
}

export function listBusMessages(store, { peer, limit = 40 } = {}) {
  const state = store.getState();
  const all = Array.isArray(state.agentMessages) ? state.agentMessages : [];
  const p = peer ? normalizePeer(peer) : '';
  const filtered = p && p !== 'all'
    ? all.filter((m) => m.from === p || m.to === p || m.to === 'all')
    : all;
  const maxItems = Math.max(1, Math.min(200, Number(limit) || 40));

  return {
    capabilities: getBusCapabilities(),
    messages: filtered.slice(-maxItems),
  };
}
