import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createSeedState } from './seed.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const DATA_FILE = process.env.VIBEPLAN_DATA_FILE
  ? path.resolve(process.env.VIBEPLAN_DATA_FILE)
  : path.join(DATA_DIR, 'workspace.json');

export function uid(prefix = 'id') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export class WorkspaceStore {
  constructor() {
    this.state = null;
    this.listeners = new Set();
    this.load();
  }

  load() {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    if (fs.existsSync(DATA_FILE)) {
      try {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        this.state = JSON.parse(raw);
        const defaults = createSeedState();
        this.state.masterMessages = this.state.masterMessages || [];
        this.state.agentMessages = this.state.agentMessages || [];
        this.state.taskDurations = this.state.taskDurations || {};
        this.state.quotaBalanceEnabled = Boolean(this.state.quotaBalanceEnabled);
        this.state.harnessSession = this.state.harnessSession || null;
        this.state.pendingAlignment = this.state.pendingAlignment || null;
        this.state.revisions = this.state.revisions || [];
        this.state.notifications = this.state.notifications || [];
        this.state.tracks = (this.state.tracks || []).map((t) => ({
          ...t,
          logs: Array.isArray(t.logs) ? t.logs : [],
        }));
        this.state.departments = this.state.departments || defaults.departments;
        this.state.commChannels = this.state.commChannels || defaults.commChannels;
        this.state.modelQuotas = (this.state.modelQuotas || defaults.modelQuotas).map((q, idx) => {
          const def = defaults.modelQuotas[idx] || {};
          return {
            usageLastHourTokens: def.usageLastHourTokens ?? 120000,
            usageLastHourCalls: def.usageLastHourCalls ?? 12,
            hourlyBuckets: def.hourlyBuckets ?? [12, 16, 18, 22, 24, 28],
            ...q,
          };
        });
        return;
      } catch {
        // Fallback to seed if corrupted
      }
    }
    this.state = createSeedState();
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmpFile = `${DATA_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  }

  getState() {
    return this.state;
  }

  reset() {
    this.state = createSeedState();
    this.state.agentMessages = this.state.agentMessages || [];
    this.state.taskDurations = this.state.taskDurations || {};
    this.state.quotaBalanceEnabled = false;
    this.state.harnessSession = null;
    this.state.pendingAlignment = null;
    this.save();
    this.emit('state', this.state);
    return this.state;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event, payload) {
    for (const fn of this.listeners) {
      try {
        fn(event, payload);
      } catch {
        this.listeners.delete(fn);
      }
    }
  }

  broadcastState() {
    this.save();
    this.emit('state', this.state);
  }

  pushNotification(notif) {
    const item = {
      id: uid('notif'),
      read: false,
      resolved: false,
      createdAt: nowIso(),
      ...notif,
    };
    this.state.notifications.unshift(item);
    this.emit('toast', { notification: item });
    return item;
  }

  consumeModelQuota(modelName, deltaPct = 2, addedTokens = 18000) {
    if (!modelName || !Array.isArray(this.state.modelQuotas)) return;
    const quota = this.state.modelQuotas.find((q) => q.model === modelName);
    if (quota) {
      quota.remainingPct = Math.max(5, Math.round(quota.remainingPct - deltaPct));
      quota.usageLastHourTokens = (quota.usageLastHourTokens || 0) + addedTokens;
      quota.usageLastHourCalls = (quota.usageLastHourCalls || 0) + 1;
      if (Array.isArray(quota.hourlyBuckets) && quota.hourlyBuckets.length > 0) {
        const lastIdx = quota.hourlyBuckets.length - 1;
        quota.hourlyBuckets[lastIdx] += Math.round(addedTokens / 1000);
      }
    }
  }

  pushMasterMessage(msg) {
    this.state.masterMessages = this.state.masterMessages || [];
    const item = {
      id: uid('msg'),
      timestamp: nowIso(),
      ...msg,
    };
    this.state.masterMessages.push(item);
    return item;
  }

  resolveTrackNotifications(trackId) {
    for (const n of this.state.notifications) {
      if (n.trackId === trackId && !n.resolved) {
        n.resolved = true;
        n.read = true;
      }
    }
    for (const m of this.state.masterMessages || []) {
      if (m.relatedTrackId === trackId && m.resolved === false) {
        m.resolved = true;
      }
    }
  }

  syncAgentStatuses() {
    const tracksById = new Map(this.state.tracks.map((t) => [t.id, t]));
    const masters = this.state.agents.filter((a) => a.role === 'master');

    for (const agent of this.state.agents) {
      if (agent.role === 'master') {
        const ownedSubIds = new Set(
          this.state.agents
            .filter(
              (a) =>
                a.role === 'sub' &&
                (masters.length <= 1 ||
                  a.ownerMasterId === agent.id ||
                  a.reportsToAgentId === agent.id)
            )
            .map((a) => a.id)
        );
        const ownedTracks = this.state.tracks.filter((tr) => {
          if (tr.status === 'superseded') return false;
          if (masters.length <= 1 || tr.ownerAgentId === agent.id) return true;
          return this.state.tasks.some(
            (task) =>
              task.trackId === tr.id &&
              (task.assignedAgentId === agent.id || ownedSubIds.has(task.assignedAgentId))
          );
        });
        const ownedTrackIds = new Set(ownedTracks.map((tr) => tr.id));
        const hasRunning =
          ownedTracks.some((tr) => tr.status === 'running') ||
          this.state.tasks.some(
            (task) => ownedTrackIds.has(task.trackId) && task.status === 'running'
          );
        const hasNeedsInput = ownedTracks.some((tr) => tr.status === 'needs_input');
        const hasReviewReady = ownedTracks.some((tr) => tr.status === 'review_ready');

        agent.status = hasRunning
          ? 'working'
          : hasNeedsInput
          ? 'waiting_human'
          : hasReviewReady
          ? 'reviewing'
          : 'idle';
        continue;
      }

      const assignedTasks = this.state.tasks.filter((task) => {
        if (task.assignedAgentId !== agent.id) return false;
        const tr = tracksById.get(task.trackId);
        return tr && tr.status !== 'superseded' && tr.status !== 'done';
      });
      const blocked = assignedTasks.find((t) => t.status === 'blocked');
      const running = assignedTasks.find((t) => t.status === 'running');
      const reviewTrack = this.state.tracks.find(
        (tr) => tr.status === 'review_ready' && tr.pendingPrompt?.agentId === agent.id
      );

      if (running) {
        agent.lifecycle = 'active';
        agent.lastActiveTrackId = running.trackId;
        agent.status = 'working';
        agent.currentTaskId = running.id;
        agent.currentTrackId = running.trackId;
      } else if (agent.lifecycle === 'closed') {
        agent.status = 'idle';
        agent.currentTaskId = undefined;
        agent.currentTrackId = undefined;
      } else if (blocked) {
        agent.status = 'waiting_human';
        agent.currentTaskId = blocked.id;
        agent.currentTrackId = blocked.trackId;
      } else if (reviewTrack) {
        agent.status = 'reviewing';
        agent.currentTrackId = reviewTrack.id;
        agent.currentTaskId = undefined;
      } else {
        agent.status = 'idle';
        agent.currentTaskId = undefined;
        agent.currentTrackId = undefined;
      }
    }
  }
}
