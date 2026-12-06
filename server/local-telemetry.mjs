import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ONE_HOUR_MS = 3_600_000;
const FIVE_HOURS_MS = 18_000_000;
const TWENTY_FOUR_HOURS_MS = 86_400_000;
const TEN_MINUTES_MS = 600_000;

const SEED_PLACEHOLDER_MODELS = new Set([
  'Claude Opus 4.6',
  'Claude Sonnet 4.6',
  'Gemini 3 Pro',
  'Claude Haiku 4.5',
  'Gemini 3 Flash',
]);

function listRecentJsonlFiles(rootDir, maxFiles, nowMs) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];

  const collected = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(fullPath);
          collected.push({ path: fullPath, mtimeMs: stat.mtimeMs });
        } catch {
          // Ignore unreadable/vanished file
        }
      }
    }
  };

  walk(rootDir);
  if (collected.length === 0) return [];

  collected.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const recent24h = collected.filter((f) => nowMs - f.mtimeMs <= TWENTY_FOUR_HOURS_MS);
  if (recent24h.length >= Math.min(4, collected.length)) {
    return recent24h.slice(0, maxFiles);
  }
  return collected.slice(0, Math.max(4, Math.min(maxFiles, collected.length)));
}

function readJsonlLines(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.split('\n');
  } catch {
    return [];
  }
}

function addToHourlyBuckets(buckets, ts, nowMs, tokens) {
  const ageMs = nowMs - ts;
  if (ageMs < -60_000 || ageMs > ONE_HOUR_MS) return;
  const clampedAge = Math.max(0, ageMs);
  const bucketIdx = 5 - Math.min(5, Math.max(0, Math.floor(clampedAge / TEN_MINUTES_MS)));
  buckets[bucketIdx] += Math.round(tokens / 1000);
}

function formatResetCountdown(resetsAtSec, nowMs) {
  if (!resetsAtSec || !Number.isFinite(Number(resetsAtSec))) {
    return '5h 滚动窗口';
  }
  const minsLeft = Math.max(0, Math.round((Number(resetsAtSec) * 1000 - nowMs) / 60_000));
  if (minsLeft === 0) return '已重置';
  const hours = Math.floor(minsLeft / 60);
  const mins = minsLeft % 60;
  return hours > 0 ? `${hours}h${mins}m 后重置` : `${mins}m 后重置`;
}

function parseCodexTelemetry(codexDir, nowMs, fallbackBudgetTokens) {
  const files = listRecentJsonlFiles(codexDir, 12, nowMs);
  if (files.length === 0) {
    return { quotas: [], primaryCodexModel: null };
  }

  const byModel = new Map();
  const ensureModel = (model) => {
    if (!byModel.has(model)) {
      byModel.set(model, {
        model,
        lastSeenMs: 0,
        usageLastHourTokens: 0,
        usageLastHourCalls: 0,
        hourlyBuckets: [0, 0, 0, 0, 0, 0],
        tokens5h: 0,
      });
    }
    return byModel.get(model);
  };

  let latestRateLimits = null;
  let latestRateTs = -1;
  let latestRateModel = null;

  for (const file of files) {
    const lines = readJsonlLines(file.path);
    let currentModel = null;
    let prevTotalTokens = -1;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        continue;
      }

      if (entry?.type === 'turn_context' && entry.payload?.model) {
        currentModel = String(entry.payload.model);
        const rec = ensureModel(currentModel);
        const turnTs = Date.parse(entry.timestamp || '') || file.mtimeMs;
        rec.lastSeenMs = Math.max(rec.lastSeenMs, turnTs);
        continue;
      }

      if (entry?.type === 'event_msg' && entry.payload?.type === 'token_count') {
        const ts = Date.parse(entry.timestamp || '') || file.mtimeMs;
        if (entry.payload?.rate_limits?.primary && ts >= latestRateTs) {
          latestRateLimits = entry.payload.rate_limits;
          latestRateTs = ts;
          latestRateModel = currentModel || latestRateModel;
        }

        const totalSnap = entry.payload?.info?.total_token_usage?.total_tokens;
        if (typeof totalSnap === 'number') {
          if (totalSnap <= prevTotalTokens) {
            continue;
          }
          prevTotalTokens = totalSnap;
        }

        const last = entry.payload?.info?.last_token_usage;
        if (last && currentModel) {
          const turnTokens = Number(last.input_tokens || 0) + Number(last.output_tokens || 0);
          const rec = ensureModel(currentModel);
          rec.lastSeenMs = Math.max(rec.lastSeenMs, ts);
          if (nowMs - ts <= ONE_HOUR_MS && ts <= nowMs + 60_000) {
            rec.usageLastHourTokens += turnTokens;
            rec.usageLastHourCalls += 1;
            addToHourlyBuckets(rec.hourlyBuckets, ts, nowMs, turnTokens);
          }
          if (nowMs - ts <= FIVE_HOURS_MS && ts <= nowMs + 60_000) {
            rec.tokens5h += turnTokens;
          }
        }
      }
    }
  }

  if (latestRateModel) {
    ensureModel(latestRateModel);
  }

  const sortedModels = [...byModel.values()].sort((a, b) => {
    if (b.lastSeenMs !== a.lastSeenMs) return b.lastSeenMs - a.lastSeenMs;
    return b.usageLastHourTokens - a.usageLastHourTokens;
  });
  const recentModels = sortedModels.filter((m) => nowMs - m.lastSeenMs <= TWENTY_FOUR_HOURS_MS);
  const models = recentModels.length > 0 ? recentModels : sortedModels.slice(0, 1);

  const hasOfficialLimits = latestRateLimits?.primary?.used_percent != null;
  const primaryRem = hasOfficialLimits
    ? Math.max(0, Math.min(100, Math.round(100 - Number(latestRateLimits.primary.used_percent))))
    : null;
  const secondaryRem =
    latestRateLimits?.secondary?.used_percent != null
      ? Math.max(0, Math.min(100, Math.round(100 - Number(latestRateLimits.secondary.used_percent))))
      : null;

  const quotas = models.map((m) => {
    if (hasOfficialLimits) {
      const remainingLabel =
        secondaryRem !== null ? `5h 余 ${primaryRem}% · 7d 余 ${secondaryRem}%` : `5h 余 ${primaryRem}%`;
      const resetLabel = formatResetCountdown(latestRateLimits.primary.resets_at, nowMs);
      return {
        model: m.model,
        provider: 'OpenAI Codex (供应商实返)',
        quotaKind: 'provider',
        remainingPct: primaryRem,
        remainingLabel,
        resetLabel,
        usageLastHourTokens: m.usageLastHourTokens,
        usageLastHourCalls: m.usageLastHourCalls,
        hourlyBuckets: m.hourlyBuckets,
        source: 'codex-live',
        _lastSeenMs: m.lastSeenMs,
      };
    }

    return {
      model: m.model,
      provider: 'OpenAI Codex (仅实测用量)',
      quotaKind: 'usage_only',
      remainingPct: null,
      remainingLabel: `5h ${Math.round(m.tokens5h / 1000)}K tok`,
      resetLabel: '供应商未返回剩余%',
      usageLastHourTokens: m.usageLastHourTokens,
      usageLastHourCalls: m.usageLastHourCalls,
      hourlyBuckets: m.hourlyBuckets,
      source: 'codex-live',
      _lastSeenMs: m.lastSeenMs,
    };
  });

  return {
    quotas,
    primaryCodexModel: models[0]?.model || null,
  };
}

function parseClaudeTelemetry(claudeDir, nowMs, claude5hBudgetTokens) {
  const files = listRecentJsonlFiles(claudeDir, 16, nowMs);
  if (files.length === 0) {
    return { quotas: [], claudeModels: [] };
  }

  const msgMap = new Map();

  for (const file of files) {
    const lines = readJsonlLines(file.path);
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
      if (!msg?.model || !msg?.usage) continue;
      const model = String(msg.model).trim();
      if (!model || model.startsWith('<')) continue;

      const u = msg.usage;
      const outputTokens = Number(u.output_tokens || 0);
      const inputTokens = Number(u.input_tokens || 0);
      const cacheCreate = Number(u.cache_creation_input_tokens || 0);
      const cacheRead = Number(u.cache_read_input_tokens || 0);
      const displayTokens = inputTokens + cacheCreate + outputTokens;
      const weightedTokens = displayTokens + Math.round(cacheRead * 0.1);
      const ts = Date.parse(entry.timestamp || '') || file.mtimeMs;
      const key = msg.id ? String(msg.id) : `${file.path}:${idx}`;

      const prev = msgMap.get(key);
      if (!prev || outputTokens > prev.outputTokens || (outputTokens === prev.outputTokens && ts > prev.ts)) {
        msgMap.set(key, {
          model,
          ts,
          outputTokens,
          displayTokens,
          weightedTokens,
        });
      }
    }
  }

  const byModel = new Map();
  for (const item of msgMap.values()) {
    if (!byModel.has(item.model)) {
      byModel.set(item.model, {
        model: item.model,
        lastSeenMs: 0,
        usageLastHourTokens: 0,
        usageLastHourCalls: 0,
        hourlyBuckets: [0, 0, 0, 0, 0, 0],
        weightedTokens5h: 0,
      });
    }
    const rec = byModel.get(item.model);
    rec.lastSeenMs = Math.max(rec.lastSeenMs, item.ts);
    if (nowMs - item.ts <= ONE_HOUR_MS && item.ts <= nowMs + 60_000) {
      rec.usageLastHourTokens += item.displayTokens;
      rec.usageLastHourCalls += 1;
      addToHourlyBuckets(rec.hourlyBuckets, item.ts, nowMs, item.displayTokens);
    }
    if (nowMs - item.ts <= FIVE_HOURS_MS && item.ts <= nowMs + 60_000) {
      rec.weightedTokens5h += item.weightedTokens;
    }
  }

  const sortedModels = [...byModel.values()].sort((a, b) => {
    if (b.lastSeenMs !== a.lastSeenMs) return b.lastSeenMs - a.lastSeenMs;
    return b.usageLastHourTokens - a.usageLastHourTokens;
  });
  const activeRecent = sortedModels.filter(
    (m) => nowMs - m.lastSeenMs <= TWENTY_FOUR_HOURS_MS && (m.weightedTokens5h > 0 || m.usageLastHourTokens > 0)
  );
  const recent24h = sortedModels.filter((m) => nowMs - m.lastSeenMs <= TWENTY_FOUR_HOURS_MS);
  const models =
    activeRecent.length > 0
      ? activeRecent
      : recent24h.length > 0
      ? recent24h
      : sortedModels.slice(0, 1);

  const quotas = models.map((m) => ({
    model: m.model,
    provider: 'Anthropic (仅实测用量)',
    quotaKind: 'usage_only',
    remainingPct: null,
    remainingLabel: `5h ${Math.round(m.weightedTokens5h / 1000)}K tok`,
    resetLabel: '供应商未下发剩余%',
    usageLastHourTokens: m.usageLastHourTokens,
    usageLastHourCalls: m.usageLastHourCalls,
    hourlyBuckets: m.hourlyBuckets,
    source: 'claude-live',
    _lastSeenMs: m.lastSeenMs,
  }));

  return {
    quotas,
    claudeModels: models.map((m) => m.model),
  };
}

export function collectLocalTelemetry(options = {}) {
  const {
    claudeDir = path.join(os.homedir(), '.claude', 'projects'),
    codexDir = path.join(os.homedir(), '.codex', 'sessions'),
    nowMs = Date.now(),
    claude5hBudgetTokens = Number(process.env.VIBEPLAN_CLAUDE_5H_BUDGET || 2_500_000),
  } = options;

  const codex = parseCodexTelemetry(codexDir, nowMs, claude5hBudgetTokens);
  const claude = parseClaudeTelemetry(claudeDir, nowMs, claude5hBudgetTokens);

  const quotas = [...codex.quotas, ...claude.quotas].map(({ _lastSeenMs, ...rest }) => rest);

  return {
    quotas,
    primaryCodexModel: codex.primaryCodexModel,
    claudeModels: claude.claudeModels,
  };
}

export function syncLocalTelemetryIntoStore(store, options = {}) {
  const state = store.getState();
  const { quotas, primaryCodexModel, claudeModels } = collectLocalTelemetry(options);

  if (quotas.length === 0) {
    return { synced: false, changed: false, modelQuotas: state.modelQuotas };
  }

  const beforeSnapshot = JSON.stringify({
    modelQuotas: state.modelQuotas,
    agentModels: (state.agents || []).map((a) => [a.id, a.model]),
    llmModels: state.llmConfig?.models || null,
  });

  const headerQuotas = (state.modelQuotas || []).filter(
    (q) => q.source === 'provider-header' && q.quotaKind === 'provider'
  );
  const headerByModel = new Map(headerQuotas.map((q) => [q.model, q]));
  const mergedQuotas = quotas.map((q) => {
    const hq = headerByModel.get(q.model);
    if (!hq) return q;
    headerByModel.delete(q.model);
    return {
      ...q,
      ...hq,
      usageLastHourTokens: q.usageLastHourTokens || hq.usageLastHourTokens || 0,
      usageLastHourCalls: q.usageLastHourCalls || hq.usageLastHourCalls || 0,
      hourlyBuckets: q.hourlyBuckets?.some((n) => n > 0) ? q.hourlyBuckets : hq.hourlyBuckets,
    };
  });
  for (const hq of headerByModel.values()) {
    mergedQuotas.push(hq);
  }

  state.modelQuotas = mergedQuotas;

  const flagship =
    claudeModels.find((m) => /opus|fable/i.test(m)) || claudeModels[0] || primaryCodexModel;
  const execModel = primaryCodexModel || claudeModels[0];
  const secondaryModel =
    claudeModels.find((m) => m !== flagship) || claudeModels[0] || primaryCodexModel;

  for (const agent of state.agents || []) {
    if (!SEED_PLACEHOLDER_MODELS.has(agent.model)) continue;

    if (agent.role === 'master') {
      agent.model = flagship;
    } else if (
      agent.id === 'agent-nova' ||
      (agent.departmentId === 'dept-exec' && agent.tier === 'balanced' && agent.id !== 'agent-pixel')
    ) {
      agent.model = execModel;
    } else if (agent.id === 'agent-pixel' || agent.id === 'agent-mint') {
      agent.model = secondaryModel;
    } else if (agent.id === 'agent-spark') {
      agent.model = execModel;
    }
  }

  if (state.llmConfig?.models) {
    if (SEED_PLACEHOLDER_MODELS.has(state.llmConfig.models.flagship)) {
      state.llmConfig.models.flagship = flagship;
    }
    if (SEED_PLACEHOLDER_MODELS.has(state.llmConfig.models.balanced)) {
      state.llmConfig.models.balanced = execModel;
    }
    if (SEED_PLACEHOLDER_MODELS.has(state.llmConfig.models.fast)) {
      state.llmConfig.models.fast = secondaryModel;
    }
  }

  const afterSnapshot = JSON.stringify({
    modelQuotas: state.modelQuotas,
    agentModels: (state.agents || []).map((a) => [a.id, a.model]),
    llmModels: state.llmConfig?.models || null,
  });

  const changed = beforeSnapshot !== afterSnapshot;
  if (changed) {
    store.broadcastState();
  }

  return { synced: true, changed, modelQuotas: state.modelQuotas };
}
