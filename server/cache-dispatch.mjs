import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyModelTier, inferProviderPeer } from './model-router.mjs';

const COMPACTION_CEILING = 180_000;
const FIVE_MIN_MS = 5 * 60 * 1000;
const CALIBRATION_TTL_MS = 60_000;

export const PROVIDER_CACHE_PRICING = {
  anthropic: { writeMult: 1.25, readMult: 0.1, outMult: 5.0, ttlMs: FIVE_MIN_MS },
  claude: { writeMult: 1.25, readMult: 0.1, outMult: 5.0, ttlMs: FIVE_MIN_MS },
  openai: { writeMult: 1.0, readMult: 0.25, outMult: 4.0, ttlMs: 10 * 60 * 1000 },
  codex: { writeMult: 1.0, readMult: 0.25, outMult: 4.0, ttlMs: 10 * 60 * 1000 },
  gemini: { writeMult: 1.0, readMult: 0.25, outMult: 4.0, ttlMs: FIVE_MIN_MS },
  local: { writeMult: 0.0, readMult: 0.0, outMult: 0.0, ttlMs: 60 * 60 * 1000 },
};

export const DEFAULT_CALIBRATION = {
  p0Full: 49_500,
  p0Light: 4_200,
  warmTurn1Cost: 21_800,
  coldTurn1Cost: 62_000,
  alpha: 0.62,
  summaryShort: 720,
  summaryLong: 1_450,
  liveMainContext: 30_000,
  liveMainModel: null,
  warmModels: [],
  sampleCount: 0,
  source: 'default',
};

let cachedCalibration = null;
let cachedCalibrationAt = 0;

function median(arr, fallback = 0) {
  if (!arr || arr.length === 0) return fallback;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function walkJsonl(dir, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonl(full, out);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

export function getModelPriceFactor(modelName, provider = '') {
  const peer = inferProviderPeer(modelName, provider);
  if (peer === 'local' || String(provider).toLowerCase() === 'local') return 0.0;
  const m = String(modelName || '').toLowerCase();
  if (/(flash-lite|nano)/.test(m)) return 0.1;
  const tier = classifyModelTier(modelName);
  if (tier === 'simple') return peer === 'gemini' ? 0.25 : 0.2;
  if (tier === 'complex') return 1.0;
  return 0.6;
}

export function getProviderPricing(modelName, provider = '') {
  const peer = inferProviderPeer(modelName, provider);
  return PROVIDER_CACHE_PRICING[peer] || PROVIDER_CACHE_PRICING.anthropic;
}

function parseClaudeJsonlTurns(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const lines = content.split('\n');
  const seen = new Set();
  const turns = [];
  for (const line of lines) {
    if (!line || !line.includes('"usage"')) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const msg = obj?.message;
    if (!msg || msg.role !== 'assistant' || !msg.usage) continue;
    const msgId = msg.id || obj.uuid;
    if (msgId && seen.has(msgId)) continue;
    if (msgId) seen.add(msgId);

    const u = msg.usage;
    const input = Number(u.input_tokens || 0);
    const cacheWrite = Number(u.cache_creation_input_tokens || 0);
    const cacheRead = Number(u.cache_read_input_tokens || 0);
    const output = Number(u.output_tokens || 0);
    const totalContext = input + cacheWrite + cacheRead;
    if (totalContext === 0 && output === 0) continue;

    turns.push({
      ts: Date.parse(obj.timestamp || '') || 0,
      model: msg.model || 'unknown',
      input,
      cacheWrite,
      cacheRead,
      output,
      totalContext,
    });
  }
  return turns;
}

export function calibrateCacheProfile(options = {}) {
  const nowMs = options.nowMs || Date.now();
  const force = Boolean(options.force);
  const disableLocal =
    !options.claudeDir &&
    (process.env.VIBEPLAN_DISABLE_LOCAL_TELEMETRY === '1' ||
      process.env.NODE_ENV === 'test');

  if (disableLocal) {
    return { ...DEFAULT_CALIBRATION };
  }

  if (!force && !options.claudeDir && cachedCalibration && nowMs - cachedCalibrationAt < CALIBRATION_TTL_MS) {
    return cachedCalibration;
  }

  const claudeDir = options.claudeDir || path.join(os.homedir(), '.claude', 'projects');
  const files = walkJsonl(claudeDir);
  if (files.length === 0) {
    return { ...DEFAULT_CALIBRATION };
  }

  const fullP0s = [];
  const lightP0s = [];
  const warmTurn1s = [];
  const coldTurn1s = [];
  const alphas = [];
  const shortSummaries = [];
  const longSummaries = [];
  const warmModels = new Set();

  let latestMainTs = 0;
  let liveMainContext = DEFAULT_CALIBRATION.liveMainContext;
  let liveMainModel = null;
  let subSampleCount = 0;

  for (const f of files) {
    const isSub = f.includes(`${path.sep}subagents${path.sep}`);
    const turns = parseClaudeJsonlTurns(f);
    if (turns.length === 0) continue;

    const first = turns[0];
    const last = turns[turns.length - 1];

    if (last.ts > 0 && nowMs - last.ts <= FIVE_MIN_MS && last.model) {
      warmModels.add(last.model);
    }

    if (!isSub) {
      if (last.ts > latestMainTs && last.totalContext > 0) {
        latestMainTs = last.ts;
        liveMainContext = last.totalContext;
        liveMainModel = last.model;
      }
      continue;
    }

    subSampleCount += 1;
    const p0 = first.totalContext;
    const hasFullTools = p0 > 15_000;
    const isWarm = first.cacheRead > 10_000;
    const totalCacheWrite = turns.reduce((s, t) => s + t.cacheWrite, 0);
    const coldWrite = first.cacheWrite + first.input;
    const contextGrowth = Math.max(0, last.totalContext - first.totalContext);
    const D = Math.max(contextGrowth, totalCacheWrite - coldWrite, 0);
    const effD = Math.min(D, COMPACTION_CEILING);
    const avgCtx = turns.reduce((s, t) => s + t.totalContext, 0) / turns.length;

    if (hasFullTools) {
      fullP0s.push(p0);
      if (isWarm) {
        warmTurn1s.push(0.1 * first.cacheRead + 1.25 * Math.max(0, p0 - first.cacheRead));
      } else {
        coldTurn1s.push(1.25 * p0);
      }
    } else if (p0 > 500) {
      lightP0s.push(p0);
    }

    if (effD > 5_000) {
      alphas.push(Math.min(1.0, Math.max(0.2, (avgCtx - p0) / effD)));
    }
    const finalOut = Math.max(0, Number(last.output || 0));
    if (turns.length <= 12) shortSummaries.push(finalOut);
    else longSummaries.push(finalOut);
  }

  const profile = {
    p0Full: Math.round(median(fullP0s, DEFAULT_CALIBRATION.p0Full)),
    p0Light: Math.round(median(lightP0s, DEFAULT_CALIBRATION.p0Light)),
    warmTurn1Cost: Math.round(median(warmTurn1s, DEFAULT_CALIBRATION.warmTurn1Cost)),
    coldTurn1Cost: Math.round(median(coldTurn1s, DEFAULT_CALIBRATION.coldTurn1Cost)),
    alpha: +median(alphas, DEFAULT_CALIBRATION.alpha).toFixed(2),
    summaryShort: Math.round(median(shortSummaries, DEFAULT_CALIBRATION.summaryShort)),
    summaryLong: Math.round(median(longSummaries, DEFAULT_CALIBRATION.summaryLong)),
    liveMainContext,
    liveMainModel,
    warmModels: [...warmModels],
    sampleCount: subSampleCount,
    source: subSampleCount > 0 ? 'local-calibrated' : 'default',
  };

  if (!options.claudeDir) {
    cachedCalibration = profile;
    cachedCalibrationAt = nowMs;
  }
  return profile;
}

/**
 * Pre-execution Workload Estimator:
 * Infers expected dirty context D and turn count T purely from observable pre-launch signals.
 */
export function estimateTaskWorkload({
  title = '',
  steps = [],
  difficulty = 'medium',
  filesCount = null,
  hasLogsOrSearch = null,
  hasFullTools = true,
} = {}) {
  const stepTitles = Array.isArray(steps)
    ? steps.map((s) => (typeof s === 'string' ? s : s?.title || '')).join(' ')
    : '';
  const combined = `${title} ${stepTitles}`.toLowerCase();
  const stepCount = Array.isArray(steps) && steps.length > 0 ? steps.length : 1;

  const heavyIoSignal =
    hasLogsOrSearch === true ||
    /(test|e2e|回归|全量|日志|log|search|grep|scan|audit|排查|梳理|调研|refactor|重构|迁移|benchmark)/.test(combined);
  const tinyEditSignal =
    /(typo|rename|文案|注释|readme|单行|小改|微调|hotfix|版本号)/.test(combined) &&
    !heavyIoSignal;

  let estTurns;
  let estDirtyTokens;

  if (tinyEditSignal && stepCount <= 2) {
    estTurns = 3;
    estDirtyTokens = 6_000;
  } else if (heavyIoSignal) {
    estTurns = Math.min(45, Math.max(10, stepCount * 6));
    estDirtyTokens = Math.min(140_000, Math.max(35_000, stepCount * 18_000));
  } else if (difficulty === 'complex' || stepCount >= 5) {
    estTurns = Math.min(40, Math.max(12, stepCount * 5));
    estDirtyTokens = Math.min(120_000, Math.max(30_000, stepCount * 14_000));
  } else if (difficulty === 'simple' && stepCount <= 2) {
    estTurns = 5;
    estDirtyTokens = 10_000;
  } else {
    estTurns = Math.min(25, Math.max(6, stepCount * 4));
    estDirtyTokens = Math.min(80_000, Math.max(18_000, stepCount * 9_000));
  }

  if (typeof filesCount === 'number' && Number.isFinite(filesCount) && filesCount > 0) {
    estDirtyTokens = Math.max(estDirtyTokens, Math.min(150_000, filesCount * 4_500));
    estTurns = Math.max(estTurns, Math.min(45, filesCount * 2 + 2));
  }

  const rAfter = Math.max(2, stepCount * 3);

  return {
    estTurns,
    estDirtyTokens,
    rAfter,
    hasFullTools: Boolean(hasFullTools),
    heavyIoSignal,
  };
}

/**
 * v4 Physics-Exact Cache-Aware Cost Model:
 * Computes equivalent input token cost for Main-Solo vs Sub-Agent dispatch.
 */
export function computeV4DispatchCosts({
  cMain,
  rAfter,
  estDirtyTokens,
  estTurns,
  parentModel = 'claude-opus',
  parentProvider = 'anthropic',
  subModel = 'claude-sonnet',
  subProvider = 'anthropic',
  isWarmPrefix = false,
  hasFullTools = true,
  calibration = DEFAULT_CALIBRATION,
}) {
  const T = Math.max(1, Number(estTurns) || 1);
  const D = Math.max(0, Number(estDirtyTokens) || 0);
  const effD = Math.min(D, COMPACTION_CEILING);
  const mainCtx = Math.max(0, Number(cMain) || 0);
  const remTurns = Math.max(0, Number(rAfter) || 0);

  const parentFactor = Math.max(0.2, getModelPriceFactor(parentModel, parentProvider));
  const subFactor = getModelPriceFactor(subModel, subProvider);
  const parentPricing = getProviderPricing(parentModel, parentProvider);
  const subPricing = getProviderPricing(subModel, subProvider);

  const P0 = hasFullTools ? calibration.p0Full : calibration.p0Light;
  const alpha = calibration.alpha;
  const estSummary = T <= 12 ? calibration.summaryShort : calibration.summaryLong;

  let turn1PrefixCost;
  if (subFactor === 0) {
    turn1PrefixCost = 0;
  } else if (hasFullTools && subPricing.writeMult === 1.25 && subPricing.readMult === 0.1) {
    turn1PrefixCost = isWarmPrefix ? calibration.warmTurn1Cost : calibration.coldTurn1Cost;
  } else {
    const sharedWarm = isWarmPrefix ? Math.min(P0 * 0.7, 35_000) : 0;
    turn1PrefixCost =
      subPricing.readMult * sharedWarm + subPricing.writeMult * Math.max(0, P0 - sharedWarm);
  }

  const subCost =
    subFactor *
      (turn1PrefixCost +
        subPricing.writeMult * D +
        subPricing.readMult * (P0 + alpha * effD) * Math.max(0, T - 1) +
        (subPricing.outMult ?? 4.0) * estSummary) +
    parentFactor * parentPricing.writeMult * estSummary;

  const soloCost =
    parentFactor *
    (parentPricing.writeMult * D +
      parentPricing.readMult * (mainCtx + alpha * effD) * Math.max(0, T - 1) +
      parentPricing.readMult * effD * remTurns +
      (parentPricing.outMult ?? 4.0) * estSummary);

  const savingsPct = soloCost > 0 ? +(((soloCost - subCost) / soloCost) * 100).toFixed(1) : 0;

  return {
    soloCost,
    subCost,
    soloCostK: +(soloCost / 1000).toFixed(1),
    subCostK: +(subCost / 1000).toFixed(1),
    savingsPct,
    recommendSub: subCost < soloCost,
    subFactor,
    parentFactor,
  };
}

export function evaluateCacheDispatch(state, options = {}) {
  const calibration = options.calibration || calibrateCacheProfile(options);
  const workload = {
    ...estimateTaskWorkload(options),
    ...(options.estDirtyTokens !== undefined ? { estDirtyTokens: Number(options.estDirtyTokens) } : {}),
    ...(options.estTurns !== undefined ? { estTurns: Number(options.estTurns) } : {}),
    ...(options.rAfter !== undefined ? { rAfter: Number(options.rAfter) } : {}),
  };

  const master = (state?.agents || []).find((a) => a.role === 'master') || state?.agents?.[0];
  const parentModel = options.parentModel || calibration.liveMainModel || master?.model || 'claude-opus';
  const parentProvider = inferProviderPeer(parentModel);
  const cMain =
    typeof options.cMain === 'number' && Number.isFinite(options.cMain)
      ? options.cMain
      : calibration.liveMainContext;

  const routing = options.routing || null;
  const candidate =
    options.subModel
      ? { model: options.subModel, provider: options.subProvider || inferProviderPeer(options.subModel), peer: inferProviderPeer(options.subModel) }
      : routing?.recommended || { model: 'claude-haiku', provider: 'anthropic', peer: 'claude' };

  const isWarmPrefix =
    typeof options.isWarmPrefix === 'boolean'
      ? options.isWarmPrefix
      : calibration.warmModels.includes(candidate.model);

  const calc = computeV4DispatchCosts({
    cMain,
    rAfter: workload.rAfter,
    estDirtyTokens: workload.estDirtyTokens,
    estTurns: workload.estTurns,
    parentModel,
    parentProvider,
    subModel: candidate.model,
    subProvider: candidate.provider,
    isWarmPrefix,
    hasFullTools: workload.hasFullTools,
    calibration,
  });

  let action = 'solo';
  if (calc.recommendSub) {
    if (calc.subFactor === 0) action = 'spawn_local';
    else if (calc.subFactor <= 0.25) action = 'spawn_fast';
    else if (calc.subFactor < 1.0) action = 'spawn_balanced';
    else action = 'spawn_flagship';
  }

  const reason = calc.recommendSub
    ? `拆 ${candidate.model} 预计省 ${calc.savingsPct}%（主控 ${Math.round(cMain / 1000)}k，Sub ${calc.subCostK}k vs Solo ${calc.soloCostK}k）`
    : `留在主控吃热缓存更省（主控 ${Math.round(cMain / 1000)}k，Solo ${calc.soloCostK}k vs Sub ${calc.subCostK}k）`;

  return {
    action,
    recommendSub: calc.recommendSub,
    targetModel: calc.recommendSub ? candidate.model : parentModel,
    targetPeer: calc.recommendSub ? candidate.peer : parentProvider,
    savingsPct: calc.savingsPct,
    soloCostK: calc.soloCostK,
    subCostK: calc.subCostK,
    mainContextK: Math.round(cMain / 1000),
    isWarmPrefix,
    workload,
    calibration: {
      source: calibration.source,
      sampleCount: calibration.sampleCount,
      p0Full: calibration.p0Full,
      p0Light: calibration.p0Light,
      alpha: calibration.alpha,
    },
    reason,
  };
}
