import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceStore } from './store.mjs';
import { syncLocalTelemetryIntoStore } from './local-telemetry.mjs';
import { pollTaskWatchers } from './task-watcher.mjs';
import { recommendSubAgentRouting } from './model-router.mjs';
import { evaluateCacheDispatch } from './cache-dispatch.mjs';
import { syncHarnessSessionIntoStore } from './session-sync.mjs';
import {
  sendBusMessage,
  readBusInbox,
  listBusMessages,
  getBusCapabilities,
  loadCustomPeers,
  saveCustomPeers,
} from './agent-bus.mjs';
import {
  createFeaturePlan,
  spawnAgent,
  forkTrack,
  restoreTrack,
  respondToTrack,
  stepSimulation,
  updateSettings,
  chatWithMaster,
  createDepartment,
  updateAgentOrg,
  createCommChannel,
  toggleCommChannel,
  deleteCommChannel,
  initWorkspace,
  reportTaskProgress,
  postMasterReport,
  exportWorkspaceMarkdown,
  quickStartPlan,
  addTaskToTrack,
  clearWorkspace,
  updateSubAgentLifecycle,
} from './orchestrator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');
const PORT = Number(process.env.PORT || 3456);

const store = new WorkspaceStore();
let simTimer = null;

function syncSimTimer() {
  const running = Boolean(store.getState().simulationRunning);
  if (running && !simTimer) {
    simTimer = setInterval(() => {
      try {
        stepSimulation(store);
      } catch (err) {
        console.error('[sim] step error:', err);
      }
    }, 3500);
  } else if (!running && simTimer) {
    clearInterval(simTimer);
    simTimer = null;
  }
}

syncSimTimer();

function isLocalTelemetryEnabled() {
  return process.env.VIBEPLAN_TELEMETRY_ENABLED !== '0' && !process.env.VIBEPLAN_DATA_FILE;
}

if (isLocalTelemetryEnabled()) {
  try {
    syncLocalTelemetryIntoStore(store);
    syncHarnessSessionIntoStore(store);
  } catch (err) {
    console.error('[telemetry] initial sync error:', err);
  }
  setInterval(() => {
    try {
      syncLocalTelemetryIntoStore(store);
    } catch (err) {
      console.error('[telemetry] sync error:', err);
    }
  }, 10_000);
  setInterval(() => {
    try {
      pollTaskWatchers(store);
      syncHarnessSessionIntoStore(store);
    } catch (err) {
      console.error('[task-watcher] poll error:', err);
    }
  }, 3_000);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error('请求体过大（超过 2MB 限制）');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('VibePlan API server running. Run `npm run build` to build the frontend.');
    return;
  }

  let filePath = path.resolve(DIST_DIR, pathname === '/' ? 'index.html' : `.${pathname}`);
  if (filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end('Internal Server Error');
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, store.getState());
    }

    if (req.method === 'GET' && pathname === '/api/bus/capabilities') {
      return sendJson(res, 200, getBusCapabilities());
    }

    if (req.method === 'GET' && pathname === '/api/bus/peers') {
      const peers = loadCustomPeers().map((p) => ({
        ...p,
        ...(p.apiKey ? { apiKey: '***' } : {}),
      }));
      return sendJson(res, 200, { peers });
    }

    if (req.method === 'POST' && pathname === '/api/bus/peers') {
      const body = await readBody(req);
      const list = Array.isArray(body) ? body : body?.peers;
      saveCustomPeers(list);
      return sendJson(res, 200, { ok: true, capabilities: getBusCapabilities() });
    }

    if (req.method === 'GET' && pathname === '/api/bus/messages') {
      const peer = url.searchParams.get('peer') || undefined;
      const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined;
      return sendJson(res, 200, listBusMessages(store, { peer, limit }));
    }

    if (req.method === 'POST' && pathname === '/api/bus/send') {
      const body = await readBody(req);
      const result = await sendBusMessage(store, body);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/bus/inbox') {
      const body = await readBody(req);
      const waitSeconds = Math.max(0, Math.min(25, Number(body?.waitSeconds) || 0));
      const deadline = Date.now() + waitSeconds * 1000;
      while (true) {
        const result = readBusInbox(store, body || {});
        if (result.count > 0 || Date.now() >= deadline) {
          return sendJson(res, 200, result);
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    if (req.method === 'GET' && pathname === '/api/export') {
      if (url.searchParams.get('format') === 'md') {
        const md = exportWorkspaceMarkdown(store.getState());
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="vibeplan-roadmap.md"',
          'Cache-Control': 'no-store',
        });
        res.end(md);
        return;
      }
      return sendJson(res, 200, store.getState());
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      let cleaned = false;
      let keepalive = null;
      let unsub = () => {};
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (keepalive) clearInterval(keepalive);
        unsub();
      };

      const safeWrite = (chunk) => {
        if (cleaned || res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        try {
          res.write(chunk);
        } catch {
          cleanup();
        }
      };

      safeWrite(`event: state\ndata: ${JSON.stringify(store.getState())}\n\n`);
      unsub = store.subscribe((event, payload) => {
        safeWrite(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      });
      keepalive = setInterval(() => {
        safeWrite(': keepalive\n\n');
      }, 15000);

      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/features') {
      const body = await readBody(req);
      const result = await createFeaturePlan(store, body);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/agents') {
      const body = await readBody(req);
      const agent = spawnAgent(store, body);
      return sendJson(res, 200, agent);
    }

    if (req.method === 'POST' && pathname === '/api/agents/lifecycle') {
      const body = await readBody(req);
      const result = updateSubAgentLifecycle(store, body);
      return sendJson(res, 200, result);
    }

    const forkMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/fork$/);
    if (req.method === 'POST' && forkMatch) {
      const body = await readBody(req);
      const track = forkTrack(store, decodeURIComponent(forkMatch[1]), body);
      return sendJson(res, 200, track);
    }

    const restoreMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/restore$/);
    if (req.method === 'POST' && restoreMatch) {
      const track = restoreTrack(store, decodeURIComponent(restoreMatch[1]));
      return sendJson(res, 200, track);
    }

    const respondMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/respond$/);
    if (req.method === 'POST' && respondMatch) {
      const body = await readBody(req);
      const track = respondToTrack(store, decodeURIComponent(respondMatch[1]), body);
      return sendJson(res, 200, track);
    }

    if (req.method === 'POST' && pathname === '/api/simulation/toggle') {
      const state = store.getState();
      state.simulationRunning = !state.simulationRunning;
      syncSimTimer();
      store.broadcastState();
      return sendJson(res, 200, { simulationRunning: state.simulationRunning });
    }

    if (req.method === 'POST' && pathname === '/api/simulation/step') {
      const result = stepSimulation(store);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/workspace/init') {
      const body = await readBody(req);
      const state = initWorkspace(store, body);
      syncSimTimer();
      return sendJson(res, 200, state);
    }

    if (req.method === 'POST' && pathname === '/api/workspace/clear') {
      const state = clearWorkspace(store);
      syncSimTimer();
      return sendJson(res, 200, state);
    }

    if (req.method === 'POST' && pathname === '/api/plans/quick-start') {
      const body = await readBody(req);
      const result = quickStartPlan(store, body);
      syncSimTimer();
      return sendJson(res, 200, result);
    }

    const addTaskMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/tasks$/);
    if (req.method === 'POST' && addTaskMatch) {
      const body = await readBody(req);
      const result = addTaskToTrack(store, decodeURIComponent(addTaskMatch[1]), body);
      return sendJson(res, 200, result);
    }

    const taskProgressMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/progress$/);
    if (req.method === 'POST' && taskProgressMatch) {
      const body = await readBody(req);
      const result = reportTaskProgress(store, decodeURIComponent(taskProgressMatch[1]), body);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/tasks/watch/poll') {
      const result = pollTaskWatchers(store);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/master/report') {
      const body = await readBody(req);
      const msg = postMasterReport(store, body);
      return sendJson(res, 200, msg);
    }

    if (req.method === 'POST' && pathname === '/api/master/chat') {
      const body = await readBody(req);
      const result = await chatWithMaster(store, body);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/org/departments') {
      const body = await readBody(req);
      const dept = createDepartment(store, body);
      return sendJson(res, 200, dept);
    }

    const orgAgentMatch = pathname.match(/^\/api\/org\/agents\/([^/]+)$/);
    if (req.method === 'POST' && orgAgentMatch) {
      const body = await readBody(req);
      const agent = updateAgentOrg(store, decodeURIComponent(orgAgentMatch[1]), body);
      return sendJson(res, 200, agent);
    }

    if (req.method === 'POST' && pathname === '/api/org/channels') {
      const body = await readBody(req);
      const ch = createCommChannel(store, body);
      return sendJson(res, 200, ch);
    }

    const chToggleMatch = pathname.match(/^\/api\/org\/channels\/([^/]+)\/toggle$/);
    if (req.method === 'POST' && chToggleMatch) {
      const ch = toggleCommChannel(store, decodeURIComponent(chToggleMatch[1]));
      return sendJson(res, 200, ch);
    }

    const chDeleteMatch = pathname.match(/^\/api\/org\/channels\/([^/]+)\/delete$/);
    if (req.method === 'POST' && chDeleteMatch) {
      const result = deleteCommChannel(store, decodeURIComponent(chDeleteMatch[1]));
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/settings') {
      const body = await readBody(req);
      const cfg = updateSettings(store, body);
      return sendJson(res, 200, cfg);
    }

    if (req.method === 'POST' && pathname === '/api/telemetry/refresh') {
      const result = syncLocalTelemetryIntoStore(store);
      return sendJson(res, 200, result);
    }

    if (req.method === 'GET' && pathname === '/api/routing') {
      const difficulty = url.searchParams.get('difficulty') || 'medium';
      const state = store.getState();
      const routing = recommendSubAgentRouting(state, { difficulty });
      const title = url.searchParams.get('title') || '';
      const filesCount = url.searchParams.get('filesCount')
        ? Number(url.searchParams.get('filesCount'))
        : null;
      const cMain = url.searchParams.get('cMain')
        ? Number(url.searchParams.get('cMain'))
        : undefined;
      const dispatch = evaluateCacheDispatch(state, {
        routing,
        difficulty,
        title,
        filesCount,
        cMain,
      });
      return sendJson(res, 200, { ...routing, dispatch });
    }

    if (req.method === 'POST' && pathname === '/api/dispatch/evaluate') {
      const body = await readBody(req);
      const state = store.getState();
      const difficulty = body?.difficulty || 'medium';
      const routing = recommendSubAgentRouting(state, { difficulty });
      const dispatch = evaluateCacheDispatch(state, {
        ...body,
        routing,
        difficulty,
      });
      return sendJson(res, 200, { routing, dispatch });
    }

    if (req.method === 'POST' && pathname === '/api/quota-balance/toggle') {
      const body = await readBody(req);
      const state = store.getState();
      state.quotaBalanceEnabled =
        typeof body?.enabled === 'boolean' ? body.enabled : !Boolean(state.quotaBalanceEnabled);
      store.broadcastState();
      return sendJson(res, 200, {
        quotaBalanceEnabled: state.quotaBalanceEnabled,
        routing: recommendSubAgentRouting(state),
      });
    }

    if (req.method === 'POST' && pathname === '/api/reset') {
      store.reset();
      if (isLocalTelemetryEnabled()) {
        try {
          syncLocalTelemetryIntoStore(store);
        } catch (err) {
          console.error('[telemetry] reset sync error:', err);
        }
      }
      syncSimTimer();
      return sendJson(res, 200, store.getState());
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not Found' });
    }

    return serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[api] error:', err);
    return sendJson(res, 400, { error: err?.message || 'Bad Request' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`VibePlan Studio listening at http://127.0.0.1:${PORT}`);
});
