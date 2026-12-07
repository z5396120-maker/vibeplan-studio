import { loadCustomPeers } from './agent-bus.mjs';

export function classifyModelTier(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (/(flash-lite|haiku|flash|mini|nano|8b|7b|small)/.test(m)) return 'simple';
  if (/(opus|fable|6\.2|\bo[134]\b|\bpro\b|pro-max|70b|405b)/.test(m)) return 'complex';
  return 'medium';
}

export function inferProviderPeer(modelName, provider) {
  const m = `${modelName || ''} ${provider || ''}`.toLowerCase();
  if (/(claude|fable|opus|sonnet|haiku|anthropic)/.test(m)) return 'claude';
  if (/(gpt|codex|openai|\bo[134]\b)/.test(m)) return 'codex';
  if (/(gemini|google)/.test(m)) return 'gemini';
  return String(provider || 'local').trim().toLowerCase() || 'local';
}

export function computeQuotaHeadroom(quota) {
  if (!quota || typeof quota !== 'object') return 50;
  if (typeof quota.remainingPct === 'number' && Number.isFinite(quota.remainingPct)) {
    return Math.max(0, Math.min(100, Math.round(quota.remainingPct)));
  }

  let tokens5h = 0;
  const label = String(quota.remainingLabel || '');
  const kMatch = label.match(/(\d+(?:\.\d+)?)\s*K\s*tok/i);
  const mMatch = label.match(/(\d+(?:\.\d+)?)\s*M\s*tok/i);
  if (mMatch) {
    tokens5h = Number(mMatch[1]) * 1_000_000;
  } else if (kMatch) {
    tokens5h = Number(kMatch[1]) * 1_000;
  } else {
    tokens5h = Number(quota.usageLastHourTokens || 0);
  }

  return Math.max(10, Math.min(95, Math.round(100 - (tokens5h / 2_500_000) * 100)));
}

function pickBestForTier(candidates, targetTier, balanceEnabled) {
  if (candidates.length === 0) return null;

  if (!balanceEnabled) {
    const exact = candidates.filter((c) => c.tier === targetTier);
    if (exact.length > 0) {
      return [...exact].sort((a, b) => b.headroom - a.headroom)[0];
    }
    const order =
      targetTier === 'simple'
        ? ['simple', 'medium', 'complex']
        : targetTier === 'complex'
        ? ['complex', 'medium', 'simple']
        : ['medium', 'simple', 'complex'];
    for (const t of order) {
      const m = candidates.filter((c) => c.tier === t);
      if (m.length > 0) return [...m].sort((a, b) => b.headroom - a.headroom)[0];
    }
    return candidates[0];
  }

  // Balance mode: prioritize highest remaining headroom, avoiding <20% when healthier peers exist
  const healthy = candidates.filter((c) => c.headroom >= 20);
  const pool = healthy.length > 0 ? healthy : candidates;

  const sorted = [...pool].sort((a, b) => {
    if (b.headroom !== a.headroom) return b.headroom - a.headroom;
    const aMatch = a.tier === targetTier ? 1 : 0;
    const bMatch = b.tier === targetTier ? 1 : 0;
    return bMatch - aMatch;
  });

  if (targetTier === 'simple') {
    const cheapHealthy = pool.filter((c) => c.tier === 'simple' || c.provider === 'Local');
    if (cheapHealthy.length > 0) {
      return [...cheapHealthy].sort((a, b) => b.headroom - a.headroom)[0];
    }
  }
  if (targetTier === 'complex') {
    const strongHealthy = pool.filter((c) => c.tier === 'complex' || c.tier === 'medium');
    if (strongHealthy.length > 0) {
      return [...strongHealthy].sort((a, b) => b.headroom - a.headroom)[0];
    }
  }
  return sorted[0];
}

export function recommendSubAgentRouting(state, { difficulty = 'medium' } = {}) {
  const balanceEnabled = Boolean(state?.quotaBalanceEnabled);
  const pool = (state?.modelQuotas || []).map((q) => ({
    model: q.model,
    provider: q.provider || 'Unknown',
    peer: inferProviderPeer(q.model, q.provider),
    tier: classifyModelTier(q.model),
    headroom: computeQuotaHeadroom(q),
    isProviderPct: typeof q.remainingPct === 'number' && Number.isFinite(q.remainingPct),
    remainingLabel: q.remainingLabel || '',
  }));

  try {
    for (const lp of loadCustomPeers()) {
      if (lp.type === 'ollama' || lp.type === 'openai') {
        const modelName = lp.model || lp.name;
        if (!pool.some((c) => c.model === modelName && c.peer === lp.name)) {
          pool.push({
            model: modelName,
            provider: 'Local',
            peer: lp.name,
            tier: classifyModelTier(modelName),
            headroom: 100,
            isProviderPct: false,
            remainingLabel: '本地零云端消耗',
          });
        }
      }
    }
  } catch {
    // Ignore custom peer read errors
  }

  const tiers = {
    simple: pickBestForTier(pool, 'simple', balanceEnabled),
    medium: pickBestForTier(pool, 'medium', balanceEnabled),
    complex: pickBestForTier(pool, 'complex', balanceEnabled),
  };

  const normDiff =
    difficulty === 'simple' || difficulty === 'complex' ? difficulty : 'medium';
  const recommended = tiers[normDiff] || tiers.medium || pool[0] || null;

  return {
    balanceEnabled,
    difficulty: normDiff,
    recommended,
    tiers,
    pool,
  };
}

export function compactRoutingForMcp(state) {
  const r = recommendSubAgentRouting(state);
  return {
    bal: r.balanceEnabled,
    simple: r.tiers.simple?.model || null,
    medium: r.tiers.medium?.model || null,
    complex: r.tiers.complex?.model || null,
    pick: r.recommended?.model || null,
    peer: r.recommended?.peer || null,
  };
}
