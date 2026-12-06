import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const TEST_PORT = 3469;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

const TMP_DATA_FILE = path.join(
  os.tmpdir(),
  `vibeplan-e2e-${process.pid}-${Date.now()}.json`
);

let serverProc = null;
let serverLogs = '';

async function waitForServerReady(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProc && serverProc.exitCode !== null) {
      throw new Error(
        `Isolated server exited prematurely with code ${serverProc.exitCode}.\nLogs:\n${serverLogs}`
      );
    }
    try {
      const res = await fetch(`${url}/api/state`);
      if (res.status === 200) {
        return;
      }
    } catch {
      // Server not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for server at ${url}.\nLogs:\n${serverLogs}`);
}

async function apiJson(method, pathname, body) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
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
  return { status: res.status, headers: res.headers, data };
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['bin/vibeplan-cli.mjs', ...args],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          VIBEPLAN_URL: BASE_URL,
        },
        timeout: 10000,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.message = `${err.message}\nstdout: ${stdout}\nstderr: ${stderr}`;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function createSseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  return {
    async nextEvent(timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const sepIdx = buffer.indexOf('\n\n');
        if (sepIdx !== -1) {
          const rawBlock = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const lines = rawBlock.split('\n');
          // Ignore keepalive comments
          if (lines.every((l) => l.startsWith(':') || l === '')) {
            continue;
          }
          let event = 'message';
          const dataLines = [];
          for (const line of lines) {
            if (line.startsWith('event:')) {
              event = line.slice('event:'.length).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice('data:'.length).trim());
            }
          }
          const rawData = dataLines.join('\n');
          return {
            event,
            data: rawData ? JSON.parse(rawData) : null,
          };
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error('Timed out waiting for SSE event');
        }

        const chunkPromise = reader.read();
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Timed out reading SSE stream')), remaining)
        );
        const { value, done } = await Promise.race([chunkPromise, timeoutPromise]);
        if (done) {
          throw new Error('SSE stream closed unexpectedly');
        }
        buffer += decoder.decode(value, { stream: true });
      }
    },
    async nextEventOfType(expectedEvent, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out waiting for SSE event "${expectedEvent}"`);
        }
        const ev = await this.nextEvent(remaining);
        if (ev.event === expectedEvent) {
          return ev;
        }
      }
    },
    async close() {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation error
      }
    },
  };
}

describe('VibePlan Studio E2E Verification (Isolated Port 3469)', () => {
  before(async () => {
    serverProc = spawn(process.execPath, ['server/server.mjs'], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        VIBEPLAN_DATA_FILE: TMP_DATA_FILE,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    serverProc.stdout.on('data', (chunk) => {
      serverLogs += chunk.toString('utf8');
    });
    serverProc.stderr.on('data', (chunk) => {
      serverLogs += chunk.toString('utf8');
    });

    await waitForServerReady(BASE_URL);
  });

  after(async () => {
    if (serverProc && serverProc.exitCode === null) {
      const exitPromise = new Promise((resolve) => {
        serverProc.once('exit', resolve);
      });
      serverProc.kill('SIGTERM');
      const forceTimer = setTimeout(() => {
        if (serverProc && serverProc.exitCode === null) {
          serverProc.kill('SIGKILL');
        }
      }, 3000);
      await exitPromise;
      clearTimeout(forceTimer);
    }
    fs.rmSync(TMP_DATA_FILE, { force: true });
  });

  it('1. GET /api/state & GET / return HTTP 200 and valid JSON / HTML', async () => {
    const stateRes = await apiJson('GET', '/api/state');
    assert.equal(stateRes.status, 200);
    assert.match(stateRes.headers.get('content-type') || '', /application\/json/i);
    assert.equal(typeof stateRes.data.projectName, 'string');
    assert.ok(Array.isArray(stateRes.data.tracks));
    assert.ok(Array.isArray(stateRes.data.tasks));
    assert.ok(Array.isArray(stateRes.data.agents));

    const rootRes = await fetch(`${BASE_URL}/`);
    assert.equal(rootRes.status, 200);
    const rootBody = await rootRes.text();
    assert.ok(rootBody.length > 0);
    const distIndexExists = fs.existsSync(path.join(PROJECT_ROOT, 'dist', 'index.html'));
    if (distIndexExists) {
      assert.match(rootRes.headers.get('content-type') || '', /text\/html/i);
      assert.match(rootBody, /<html|<!doctype html/i);
    } else {
      assert.match(rootBody, /VibePlan/i);
    }
  });

  it('2. POST /api/workspace/init initializes a custom project and persists it', async () => {
    const initPayload = {
      projectName: 'Isolated E2E Project',
      milestones: [
        { id: 'ms-e2e-1', title: 'M1 Core', status: 'running', order: 1 },
      ],
      epics: [
        { id: 'epic-e2e-1', milestoneId: 'ms-e2e-1', title: 'Epic E2E', order: 1 },
      ],
      tracks: [
        {
          id: 'track-e2e-1',
          epicId: 'epic-e2e-1',
          code: 'E1',
          title: 'Primary Verification Track',
          description: 'Track for isolated API/SSE/CLI verification',
          version: 1,
          lineageId: 'lineage-e2e-1',
          status: 'running',
          ownerAgentId: 'agent-spark',
          logs: [],
        },
        {
          id: 'track-e2e-2',
          epicId: 'epic-e2e-1',
          code: 'E2',
          title: 'Secondary CLI Track',
          description: 'Track for CLI progress verification',
          version: 1,
          lineageId: 'lineage-e2e-2',
          status: 'running',
          ownerAgentId: 'agent-spark',
          logs: [],
        },
      ],
      tasks: [
        {
          id: 'task-e2e-1',
          trackId: 'track-e2e-1',
          title: 'Verify SSE Live Completion',
          detail: 'Complete via /api/tasks/:id/progress',
          assignedAgentId: 'agent-spark',
          status: 'running',
          progress: 20,
          order: 1,
        },
        {
          id: 'task-e2e-2',
          trackId: 'track-e2e-2',
          title: 'Verify CLI Progress Update',
          detail: 'Update via vibeplan-cli report-task',
          assignedAgentId: 'agent-spark',
          status: 'pending',
          progress: 0,
          order: 1,
        },
      ],
    };

    const res = await apiJson('POST', '/api/workspace/init', initPayload);
    assert.equal(res.status, 200);
    assert.equal(res.data.projectName, 'Isolated E2E Project');
    assert.equal(res.data.milestones.length, 1);
    assert.equal(res.data.epics.length, 1);
    assert.equal(res.data.tracks.length, 2);
    assert.equal(res.data.tasks.length, 2);

    const checkState = await apiJson('GET', '/api/state');
    assert.equal(checkState.status, 200);
    assert.equal(checkState.data.projectName, 'Isolated E2E Project');

    assert.ok(fs.existsSync(TMP_DATA_FILE), 'Temp data file should be created');
    const persisted = JSON.parse(fs.readFileSync(TMP_DATA_FILE, 'utf8'));
    assert.equal(persisted.projectName, 'Isolated E2E Project');
    assert.equal(persisted.tasks.length, 2);
  });

  it('3. GET /api/events (SSE) receives initial state AND live update on task completion', async () => {
    const controller = new AbortController();
    const sseRes = await fetch(`${BASE_URL}/api/events`, {
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/i);

    const sse = createSseReader(sseRes);
    try {
      const initial = await sse.nextEvent();
      assert.equal(initial.event, 'state');
      assert.equal(initial.data.projectName, 'Isolated E2E Project');

      const progressRes = await apiJson('POST', '/api/tasks/task-e2e-1/progress', {
        status: 'done',
        progress: 100,
        outputSummary: 'Completed in E2E test',
        tokensUsed: 5000,
      });
      assert.equal(progressRes.status, 200);
      assert.equal(progressRes.data.task.status, 'done');
      assert.equal(progressRes.data.task.progress, 100);
      assert.equal(progressRes.data.track.status, 'review_ready');

      const liveUpdate = await sse.nextEventOfType('state');
      assert.equal(liveUpdate.event, 'state');
      const updatedTask = liveUpdate.data.tasks.find((t) => t.id === 'task-e2e-1');
      const updatedTrack = liveUpdate.data.tracks.find((tr) => tr.id === 'track-e2e-1');
      assert.equal(updatedTask.status, 'done');
      assert.equal(updatedTask.progress, 100);
      assert.equal(updatedTrack.status, 'review_ready');
    } finally {
      await sse.close();
      controller.abort();
    }
  });

  it('4. POST /api/master/report creates a master message visible in /api/state', async () => {
    const reportRes = await apiJson('POST', '/api/master/report', {
      content: 'E2E Master status report payload',
      kind: 'report',
      relatedTrackId: 'track-e2e-1',
      pushToast: true,
    });
    assert.equal(reportRes.status, 200);
    assert.ok(reportRes.data.id);
    assert.equal(reportRes.data.role, 'master');
    assert.equal(reportRes.data.content, 'E2E Master status report payload');

    const stateRes = await apiJson('GET', '/api/state');
    assert.equal(stateRes.status, 200);
    const found = stateRes.data.masterMessages.find((m) => m.id === reportRes.data.id);
    assert.ok(found, 'Created master message should appear in /api/state');
    assert.equal(found.relatedTrackId, 'track-e2e-1');
  });

  it('6. POST /api/org/departments + POST /api/org/channels updates org & channels', async () => {
    const deptRes = await apiJson('POST', '/api/org/departments', {
      name: 'QA Automation Dept',
      kind: 'review',
      color: '#10b981',
      description: 'Automated E2E verification unit',
    });
    assert.equal(deptRes.status, 200);
    assert.ok(deptRes.data.id);
    assert.equal(deptRes.data.name, 'QA Automation Dept');
    assert.equal(deptRes.data.kind, 'review');

    const chRes = await apiJson('POST', '/api/org/channels', {
      fromId: 'agent-spark',
      toId: 'agent-atlas',
      direction: 'two_way',
      rule: 'E2E test report channel',
    });
    assert.equal(chRes.status, 200);
    assert.ok(chRes.data.id);
    assert.equal(chRes.data.direction, 'two_way');
    assert.equal(chRes.data.enabled, true);

    const stateRes = await apiJson('GET', '/api/state');
    assert.ok(stateRes.data.departments.some((d) => d.id === deptRes.data.id));
    assert.ok(stateRes.data.commChannels.some((c) => c.id === chRes.data.id));
  });

  it('7. GET /api/export?format=md returns 200, text/markdown, and contains project & task info', async () => {
    const res = await fetch(`${BASE_URL}/api/export?format=md`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/markdown/i);
    const md = await res.text();
    assert.ok(md.includes('Isolated E2E Project'));
    assert.ok(md.includes('Verify CLI Progress Update'));
  });

  it('8. CLI status and report-task succeed with VIBEPLAN_URL=http://127.0.0.1:3469', async () => {
    const statusOut = await runCli(['status']);
    const statusJson = JSON.parse(statusOut.stdout);
    assert.equal(statusJson.projectName, 'Isolated E2E Project');
    assert.equal(typeof statusJson.tracks, 'number');
    assert.equal(typeof statusJson.tasks, 'number');

    const reportOut = await runCli([
      'report-task',
      'task-e2e-2',
      '--status',
      'running',
      '--progress',
      '75',
      '--summary',
      'CLI progress verified',
      '--tokens',
      '12000',
    ]);
    const reportJson = JSON.parse(reportOut.stdout);
    assert.equal(reportJson.task.id, 'task-e2e-2');
    assert.equal(reportJson.task.status, 'running');
    assert.equal(reportJson.task.progress, 75);
    assert.equal(reportJson.task.outputSummary, 'CLI progress verified');

    const stateRes = await apiJson('GET', '/api/state');
    const updated = stateRes.data.tasks.find((t) => t.id === 'task-e2e-2');
    assert.equal(updated.progress, 75);
    assert.equal(updated.status, 'running');
  });

  it('5. POST /api/tracks/:id/fork + POST /api/tracks/:id/restore supersedes and restores versions', async () => {
    const resetRes = await apiJson('POST', '/api/reset');
    assert.equal(resetRes.status, 200);
    const seedTrack = resetRes.data.tracks.find((t) => t.status !== 'superseded');
    assert.ok(seedTrack, 'Seed state should have an active track');

    const forkRes = await apiJson('POST', `/api/tracks/${encodeURIComponent(seedTrack.id)}/fork`, {
      title: `${seedTrack.title} v2`,
      description: 'Forked for version testing',
      changeReason: 'Testing fork lifecycle',
      tasks: [
        {
          title: 'Forked Subtask',
          detail: 'Subtask in v2',
          assignedAgentId: 'agent-spark',
        },
      ],
    });
    assert.equal(forkRes.status, 200, `Expected 200 on fork, got ${forkRes.status}: ${JSON.stringify(forkRes.data)}`);
    const v2Track = forkRes.data;
    assert.equal(v2Track.version, seedTrack.version + 1);
    assert.equal(v2Track.status, 'running');
    assert.equal(v2Track.supersedesTrackId, seedTrack.id);

    const afterForkState = await apiJson('GET', '/api/state');
    const v1AfterFork = afterForkState.data.tracks.find((t) => t.id === seedTrack.id);
    assert.equal(v1AfterFork.status, 'superseded');
    assert.equal(v1AfterFork.supersededByTrackId, v2Track.id);

    const restoreRes = await apiJson('POST', `/api/tracks/${encodeURIComponent(seedTrack.id)}/restore`);
    assert.equal(restoreRes.status, 200, `Expected 200 on restore, got ${restoreRes.status}: ${JSON.stringify(restoreRes.data)}`);
    const v3Track = restoreRes.data;
    assert.equal(v3Track.version, v2Track.version + 1);
    assert.equal(v3Track.status, 'running');
    assert.match(v3Track.title, new RegExp(`已恢复自 v${seedTrack.version}`));

    const afterRestoreState = await apiJson('GET', '/api/state');
    const v2AfterRestore = afterRestoreState.data.tracks.find((t) => t.id === v2Track.id);
    assert.equal(v2AfterRestore.status, 'superseded');
    assert.equal(v2AfterRestore.supersededByTrackId, v3Track.id);
  });

  it('9. stdio MCP server handles initialize, tools/list, and all core vibeplan_* tool calls', async () => {
    const mcpProc = spawn(process.execPath, [path.join(PROJECT_ROOT, 'bin/vibeplan-mcp.mjs')], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, VIBEPLAN_URL: BASE_URL },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const pending = new Map();
    let buffer = '';
    mcpProc.stdout.setEncoding('utf8');
    mcpProc.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const msg = JSON.parse(trimmed);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const { resolve } = pending.get(msg.id);
          pending.delete(msg.id);
          resolve(msg);
        }
      }
    });

    let nextId = 1;
    const rpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP RPC timeout for ${method}`));
        }, 5000);
        pending.set(id, {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        mcpProc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    try {
      const initRes = await rpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'codex-test', version: '1.0.0' },
      });
      assert.equal(initRes.result.serverInfo.name, 'vibeplan');
      assert.ok(initRes.result.capabilities.prompts);
      assert.match(initRes.result.instructions, /15%/);
      assert.match(initRes.result.instructions, /50%/);
      assert.match(initRes.result.instructions, /80%/);
      assert.match(initRes.result.instructions, /100%/);

      mcpProc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

      const promptsListRes = await rpc('prompts/list', {});
      assert.ok(promptsListRes.result.prompts.some((p) => p.name === 'vibeplan_execute'));

      const promptGetRes = await rpc('prompts/get', {
        name: 'vibeplan_execute',
        arguments: { task: 'Smoke test task' },
      });
      assert.match(promptGetRes.result.messages[0].content.text, /Smoke test task/);

      const listRes = await rpc('tools/list', {});
      const toolNames = listRes.result.tools.map((t) => t.name);
      assert.equal(toolNames.length, 8);
      for (const expected of [
        'vibeplan_get_state',
        'vibeplan_start_plan',
        'vibeplan_update_task',
        'vibeplan_add_task',
        'vibeplan_fork_plan',
        'vibeplan_master_report',
        'vibeplan_check_human_response',
        'vibeplan_export_markdown',
      ]) {
        assert.ok(toolNames.includes(expected), `Missing tool ${expected}`);
      }

      const startRes = await rpc('tools/call', {
        name: 'vibeplan_start_plan',
        arguments: {
          projectName: 'Codex MCP Live Test',
          planTitle: 'Implement MCP Integration',
          sourceClient: 'Codex',
          steps: [
            { title: 'Step 1: Implement server', dept: 'execution', agent: 'Nova' },
            { title: 'Step 2: Verify tests', dept: 'review', agent: 'Spark' },
          ],
        },
      });
      assert.equal(startRes.result.isError, false);
      const started = JSON.parse(startRes.result.content[0].text);
      assert.equal(started.projectName, 'Codex MCP Live Test');
      assert.equal(started.tasks.length, 2);

      const firstTaskId = started.tasks[0].id;
      const trackId = started.track.id;

      const updateRes = await rpc('tools/call', {
        name: 'vibeplan_update_task',
        arguments: {
          taskId: firstTaskId,
          status: 'done',
          progress: 100,
          outputSummary: 'MCP task done',
        },
      });
      assert.equal(updateRes.result.isError, false);
      const updated = JSON.parse(updateRes.result.content[0].text);
      assert.equal(updated.task.status, 'done');
      assert.equal(updated.task.progress, 100);

      const addRes = await rpc('tools/call', {
        name: 'vibeplan_add_task',
        arguments: {
          trackId,
          title: 'Step 3: Security audit',
          dept: 'review',
          agent: 'Mint',
        },
      });
      assert.equal(addRes.result.isError, false);
      const added = JSON.parse(addRes.result.content[0].text);
      assert.equal(added.task.title, 'Step 3: Security audit');

      const reportRes = await rpc('tools/call', {
        name: 'vibeplan_master_report',
        arguments: {
          content: 'Codex MCP milestone update',
          kind: 'report',
          relatedTrackId: trackId,
        },
      });
      assert.equal(reportRes.result.isError, false);

      const checkRes = await rpc('tools/call', {
        name: 'vibeplan_check_human_response',
        arguments: { trackId, waitSeconds: 0 },
      });
      assert.equal(checkRes.result.isError, false);
      const checked = JSON.parse(checkRes.result.content[0].text);
      assert.equal(checked.trackId, trackId);
    } finally {
      mcpProc.kill('SIGTERM');
    }
  });
});
