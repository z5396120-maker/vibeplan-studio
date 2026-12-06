#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const BASE_URL = (process.env.VIBEPLAN_URL || 'http://127.0.0.1:3456').replace(/\/$/, '');

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);

const SERVER_INSTRUCTIONS = [
  'VibePlan Studio is a live multi-agent engineering plan & progress board (http://127.0.0.1:3456/).',
  'STRICT EXECUTION RULES:',
  '1. Result-Only Communication: Do NOT output verbose step-by-step narration or process chitchat to the user. Report only concise final results (changed files, quantified test/build metrics, or concrete blockers).',
  '2. Plan First: For any task with >= 2 steps, silently call `vibeplan_start_plan` first (steps[].title <= 14 chars, fill sourceClient).',
  '3. Quantified Progress Scale (NEVER guess arbitrary %):',
  '   - 0% (pending): not started',
  '   - 15% (running): target files & scope located',
  '   - 50% (running): core code/docs written',
  '   - 80% (running): typecheck/build passed, awaiting final tests/review',
  '   - 100% (done): all checks/tests passed (attach quantified result)',
  '   - blocked: awaiting human decision (keep current % and provide options via `vibeplan_master_report`)',
  '4. Concise Telemetry: Keep `outputSummary` <= 40 chars with quantified facts only (e.g. "改3文件 · tsc 0错 · 9/9 test pass").',
  '5. Finish: Call `vibeplan_master_report` (kind: "review") once all steps reach 100%.',
].join('\n');

const PROMPTS = [
  {
    name: 'vibeplan_execute',
    description: '按量化进度（0/15/50/80/100%）与极简结果规则通过 VibePlan MCP 执行任务',
    arguments: [
      {
        name: 'task',
        description: '需要执行的工程任务描述',
        required: false,
      },
    ],
  },
];

const TOOLS = [
  {
    name: 'vibeplan_get_state',
    description:
      'Get current project name, active tracks, tasks (IDs, titles, status, progress, assignees), unresolved alerts, and dashboard URL.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'vibeplan_start_plan',
    description:
      'Publish a new engineering plan (with ordered steps) to the live VibePlan Studio dashboard and get trackId + taskIds for live progress updates.',
    inputSchema: {
      type: 'object',
      required: ['planTitle', 'steps'],
      properties: {
        projectName: { type: 'string', description: 'Optional project name' },
        planTitle: { type: 'string', description: 'Title of the plan / track' },
        planSummary: { type: 'string', description: 'Short summary of the goal' },
        sourceClient: {
          type: 'string',
          description: 'Client name, e.g. "Claude Code" or "Codex App"',
        },
        replaceWorkspace: {
          type: 'boolean',
          description: 'If true (default), replaces current board tasks with this plan; if false, appends.',
        },
        steps: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['title'],
            properties: {
              title: { type: 'string', description: 'Concise step title (<= 14 chars)' },
              detail: { type: 'string' },
              dept: { type: 'string', enum: ['execution', 'review'] },
              agent: { type: 'string', description: 'Optional agent name (Nova, Pixel, Mint, Spark)' },
              status: { type: 'string', enum: ['pending', 'running', 'blocked', 'done'] },
              progress: { type: 'number', minimum: 0, maximum: 100 },
            },
          },
        },
      },
    },
  },
  {
    name: 'vibeplan_update_task',
    description:
      'Update task status, quantified progress (0|15|50|80|100), and concise result-only outputSummary (<= 40 chars).',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        taskId: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'running', 'blocked', 'done'] },
        progress: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          description: 'Use objective milestone scale: 0 (pending), 15 (located), 50 (implemented), 80 (built), 100 (verified).',
        },
        outputSummary: {
          type: 'string',
          description: 'Quantified result-only fact <= 40 chars (e.g. "tsc 0错 · 9/9 test pass").',
        },
        tokensUsed: { type: 'number', minimum: 0 },
      },
    },
  },
  {
    name: 'vibeplan_add_task',
    description: 'Dynamically append a new task to an existing track on the live VibePlan board.',
    inputSchema: {
      type: 'object',
      required: ['trackId', 'title'],
      properties: {
        trackId: { type: 'string' },
        title: { type: 'string' },
        detail: { type: 'string' },
        agent: { type: 'string' },
        dept: { type: 'string', enum: ['execution', 'review'] },
        status: { type: 'string', enum: ['pending', 'running', 'blocked', 'done'] },
        progress: { type: 'number', minimum: 0, maximum: 100 },
      },
    },
  },
  {
    name: 'vibeplan_fork_plan',
    description: 'Fork an existing track into a new version branch (superseding the old track) when changing plans.',
    inputSchema: {
      type: 'object',
      required: ['trackId', 'title', 'changeReason', 'tasks'],
      properties: {
        trackId: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        changeReason: { type: 'string' },
        tasks: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['title'],
            properties: {
              title: { type: 'string' },
              detail: { type: 'string' },
              assignedAgentId: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'vibeplan_master_report',
    description: 'Post a Master Agent report, review request, or decision prompt to the VibePlan chat & toast feed.',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string' },
        kind: { type: 'string', enum: ['report', 'decision', 'review', 'chat'] },
        relatedTrackId: { type: 'string' },
        options: {
          type: 'array',
          items: { type: 'string' },
        },
        pushToast: { type: 'boolean' },
      },
    },
  },
  {
    name: 'vibeplan_check_human_response',
    description:
      'Check if the human user has replied, approved, or rejected a track in the VibePlan UI (optionally polling up to 25s).',
    inputSchema: {
      type: 'object',
      required: ['trackId'],
      properties: {
        trackId: { type: 'string' },
        waitSeconds: { type: 'number', minimum: 0, maximum: 25 },
        sinceTimestamp: { type: 'string' },
      },
    },
  },
  {
    name: 'vibeplan_export_markdown',
    description: 'Export the current VibePlan roadmap, organization, tasks, and model quotas as Markdown.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  writeMessage({
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  });
}

async function probeServer() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(`${BASE_URL}/api/state`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureServerRunning() {
  if (await probeServer()) return;

  let parsed;
  try {
    parsed = new URL(BASE_URL);
  } catch {
    throw new Error(`Invalid VIBEPLAN_URL: ${BASE_URL}`);
  }

  const isLocal3456 =
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
    (parsed.port === '' || parsed.port === '3456');

  if (!isLocal3456) {
    throw new Error(`VibePlan server unreachable at ${BASE_URL}`);
  }

  const serverScript = path.join(ROOT_DIR, 'server', 'server.mjs');
  const dataDir = path.join(ROOT_DIR, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const logFd = fs.openSync(path.join(dataDir, 'vibeplan-studio.log'), 'a');

  const child = spawn(process.execPath, [serverScript], {
    cwd: ROOT_DIR,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await probeServer()) return;
  }
  throw new Error(`Timed out waiting for VibePlan server at ${BASE_URL}`);
}

async function apiJson(method, route, body) {
  await ensureServerRunning();
  const res = await fetch(`${BASE_URL}${route}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text}`);
  }
  return data;
}

async function apiText(route) {
  await ensureServerRunning();
  const res = await fetch(`${BASE_URL}${route}`);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return text;
}

function summarizeState(state) {
  const agentsById = new Map((state.agents || []).map((a) => [a.id, a]));
  const activeTracks = (state.tracks || []).filter((t) => t.status !== 'superseded');
  return {
    boardUrl: `${BASE_URL}/`,
    projectName: state.projectName,
    activeTracks: activeTracks.map((tr) => ({
      id: tr.id,
      code: tr.code,
      version: tr.version,
      title: tr.title,
      status: tr.status,
      tasks: (state.tasks || [])
        .filter((t) => t.trackId === tr.id)
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          progress: t.progress,
          assignee: agentsById.get(t.assignedAgentId)?.name || t.assignedAgentId,
          outputSummary: t.outputSummary || undefined,
        })),
    })),
    unresolvedNotifications: (state.notifications || []).filter((n) => !n.resolved).length,
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'vibeplan_get_state': {
      const state = await apiJson('GET', '/api/state');
      return summarizeState(state);
    }
    case 'vibeplan_start_plan': {
      return await apiJson('POST', '/api/plans/quick-start', args);
    }
    case 'vibeplan_update_task': {
      const { taskId, ...rest } = args;
      if (!taskId || typeof taskId !== 'string') {
        throw new Error('taskId is required');
      }
      return await apiJson('POST', `/api/tasks/${encodeURIComponent(taskId)}/progress`, rest);
    }
    case 'vibeplan_add_task': {
      const { trackId, ...rest } = args;
      if (!trackId || typeof trackId !== 'string') {
        throw new Error('trackId is required');
      }
      return await apiJson('POST', `/api/tracks/${encodeURIComponent(trackId)}/tasks`, rest);
    }
    case 'vibeplan_fork_plan': {
      const { trackId, title, description = '', changeReason, tasks } = args;
      if (!trackId || typeof trackId !== 'string') {
        throw new Error('trackId is required');
      }
      const state = await apiJson('GET', '/api/state');
      const fallbackAgentId =
        state.agents?.find((a) => a.role === 'sub')?.id || state.agents?.[0]?.id || 'agent-nova';
      const normalizedTasks = (tasks || []).map((t) => ({
        title: t.title,
        detail: t.detail || t.title,
        assignedAgentId: t.assignedAgentId || fallbackAgentId,
      }));
      return await apiJson('POST', `/api/tracks/${encodeURIComponent(trackId)}/fork`, {
        title,
        description,
        changeReason,
        tasks: normalizedTasks,
      });
    }
    case 'vibeplan_master_report': {
      return await apiJson('POST', '/api/master/report', args);
    }
    case 'vibeplan_check_human_response': {
      const { trackId, waitSeconds = 0, sinceTimestamp } = args;
      if (!trackId || typeof trackId !== 'string') {
        throw new Error('trackId is required');
      }
      const maxWaitMs = Math.max(0, Math.min(25, Number(waitSeconds) || 0)) * 1000;
      const deadline = Date.now() + maxWaitMs;

      while (true) {
        const state = await apiJson('GET', '/api/state');
        const track = (state.tracks || []).find((t) => t.id === trackId);
        if (!track) {
          throw new Error(`Track not found: ${trackId}`);
        }
        const userMessages = (state.masterMessages || []).filter(
          (m) =>
            m.role === 'user' &&
            (!sinceTimestamp || (m.timestamp && m.timestamp > sinceTimestamp))
        );
        const latestUserMsg = userMessages[userMessages.length - 1] || null;
        const resolved =
          (track.status !== 'needs_input' && track.status !== 'review_ready') ||
          Boolean(latestUserMsg);

        if (resolved || Date.now() >= deadline) {
          return {
            trackId: track.id,
            status: track.status,
            resolved,
            latestUserMessage: latestUserMsg,
            latestLogs: (track.logs || []).slice(-3),
          };
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    case 'vibeplan_export_markdown': {
      return await apiText('/api/export?format=md');
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      const clientVersion = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(clientVersion)
        ? clientVersion
        : '2024-11-05';
      if (!isNotification) {
        sendResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: 'vibeplan',
            version: '1.0.0',
          },
          instructions: SERVER_INSTRUCTIONS,
        });
      }
      return;
    }

    if (method === 'ping') {
      if (!isNotification) sendResult(id, {});
      return;
    }

    if (method === 'prompts/list') {
      if (!isNotification) sendResult(id, { prompts: PROMPTS });
      return;
    }

    if (method === 'prompts/get') {
      const promptName = params?.name;
      if (promptName !== 'vibeplan_execute') {
        if (!isNotification) sendError(id, -32602, `Unknown prompt: ${promptName}`);
        return;
      }
      const taskArg = typeof params?.arguments?.task === 'string' ? params.arguments.task.trim() : '';
      const text = [
        SERVER_INSTRUCTIONS,
        taskArg ? `\n当前任务：${taskArg}` : '\n请按上述规则静默推进当前任务并只输出最终量化结果。',
      ].join('\n');
      if (!isNotification) {
        sendResult(id, {
          description: PROMPTS[0].description,
          messages: [
            {
              role: 'user',
              content: { type: 'text', text },
            },
          ],
        });
      }
      return;
    }

    if (method === 'tools/list') {
      if (!isNotification) sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
        if (!isNotification) {
          sendResult(id, {
            content: [{ type: 'text', text }],
            isError: false,
          });
        }
      } catch (err) {
        if (!isNotification) {
          sendResult(id, {
            content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
            isError: true,
          });
        }
      }
      return;
    }

    if (!isNotification) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    process.stderr.write(`[vibeplan-mcp] internal error: ${err?.stack || err}\n`);
    if (!isNotification) {
      sendError(id, -32603, err?.message || 'Internal error');
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[vibeplan-mcp] invalid JSON: ${err.message}\n`);
    return;
  }
  void handleRequest(msg);
});
