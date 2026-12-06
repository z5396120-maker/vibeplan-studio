#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.env.VIBEPLAN_URL || 'http://127.0.0.1:3456').replace(/\/+$/, '');

function printUsage() {
  console.error(`Usage: vibeplan-cli <command> [options]

Commands:
  status
  init <jsonFile>
  report-task <taskId> [--progress <0-100>] [--status <pending|running|blocked|done>] [--summary "<text>"] [--tokens <n>]
  master-report "<text>" [--kind report|review|decision] [--track <trackId>]
  export-md [outFile]`);
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i++;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

async function requestJson(method, route, body) {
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

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printUsage();
    process.exit(command ? 0 : 1);
  }

  const { positionals, flags } = parseArgs(rest);

  if (command === 'status') {
    const state = await requestJson('GET', '/api/state');
    const activeTracks = (state.tracks || []).filter((t) => t.status !== 'superseded');
    const activeTrackIds = new Set(activeTracks.map((t) => t.id));
    const tasks = (state.tasks || []).filter(
      (t) => activeTrackIds.has(t.trackId) && t.status !== 'cancelled'
    );
    const overallPct = tasks.length
      ? Math.round(tasks.reduce((s, t) => s + Number(t.progress || 0), 0) / tasks.length)
      : 0;
    console.log(
      JSON.stringify(
        {
          projectName: state.projectName,
          overallProgressPct: overallPct,
          tracks: activeTracks.length,
          tasks: tasks.length,
          doneTasks: tasks.filter((t) => t.status === 'done').length,
          agents: (state.agents || []).length,
        },
        null,
        2
      )
    );
    return;
  }

  if (command === 'init') {
    const jsonFile = positionals[0];
    if (!jsonFile) {
      throw new Error('init requires <jsonFile>');
    }
    const resolved = path.resolve(jsonFile);
    const raw = fs.readFileSync(resolved, 'utf8');
    const payload = JSON.parse(raw);
    const state = await requestJson('POST', '/api/workspace/init', payload);
    console.log(
      `Initialized workspace "${state.projectName}" (${(state.tracks || []).length} tracks, ${(state.tasks || []).length} tasks)`
    );
    return;
  }

  if (command === 'report-task') {
    const taskId = positionals[0];
    if (!taskId) {
      throw new Error('report-task requires <taskId>');
    }
    const payload = {};
    if (flags.progress !== undefined) {
      if (flags.progress === true || flags.progress === '') {
        throw new Error('--progress requires a numeric value (0-100)');
      }
      const p = Number(flags.progress);
      if (!Number.isFinite(p) || p < 0 || p > 100) {
        throw new Error('--progress must be a number between 0 and 100');
      }
      payload.progress = p;
    }
    if (flags.status !== undefined) {
      if (flags.status === true || flags.status === '') {
        throw new Error('--status requires a value (pending|running|blocked|done)');
      }
      payload.status = String(flags.status);
    }
    if (flags.summary !== undefined) {
      if (flags.summary === true) {
        throw new Error('--summary requires a string value');
      }
      payload.outputSummary = String(flags.summary);
    }
    if (flags.tokens !== undefined) {
      if (flags.tokens === true || flags.tokens === '') {
        throw new Error('--tokens requires a non-negative number');
      }
      const tok = Number(flags.tokens);
      if (!Number.isFinite(tok) || tok < 0) {
        throw new Error('--tokens must be a non-negative number');
      }
      payload.tokensUsed = tok;
    }
    const result = await requestJson(
      'POST',
      `/api/tasks/${encodeURIComponent(taskId)}/progress`,
      payload
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'master-report') {
    const content = positionals[0];
    if (!content) {
      throw new Error('master-report requires "<text>"');
    }
    const payload = { content };
    if (flags.kind !== undefined) {
      payload.kind = String(flags.kind);
    }
    if (flags.track !== undefined) {
      payload.relatedTrackId = String(flags.track);
    }
    if (flags.toast !== undefined) {
      payload.pushToast = flags.toast !== 'false';
    }
    const msg = await requestJson('POST', '/api/master/report', payload);
    console.log(JSON.stringify(msg, null, 2));
    return;
  }

  if (command === 'export-md') {
    const res = await fetch(`${BASE_URL}/api/export?format=md`);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }
    const md = await res.text();
    const outFile = positionals[0];
    if (outFile) {
      const resolved = path.resolve(outFile);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, md, 'utf8');
      console.log(`Exported Markdown to ${resolved}`);
    } else {
      process.stdout.write(md);
    }
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((err) => {
  console.error(`[vibeplan-cli] Error: ${err.message}`);
  process.exit(1);
});
