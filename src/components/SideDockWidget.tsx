import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Cpu,
  Crown,
  GitBranch,
  Info,
  Maximize2,
  MessageSquare,
  Pause,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Send,
  Shield,
  SkipForward,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  AGENT_STATUS_LABEL,
  TIER_LABEL,
  TRACK_STATUS_LABEL,
  type Agent,
  type Department,
  type Epic,
  type MasterMessage,
  type Milestone,
  type ModelQuota,
  type NotificationItem,
  type RevisionEvent,
  type Task,
  type Track,
} from '../types';
import { ProgressRing } from './ProgressRing';

export type DockState = 'collapsed' | 'peek' | 'expanded';
export type DockSide = 'right' | 'left';

type BookmarkTarget = { kind: 'master' } | { kind: 'agent'; agentId: string } | null;

interface SideDockWidgetProps {
  dockState: DockState;
  dockSide: DockSide;
  selectedTrackId: string | null;
  milestones: Milestone[];
  epics: Epic[];
  tracks: Track[];
  tasks: Task[];
  agents: Agent[];
  departments: Department[];
  modelQuotas: ModelQuota[];
  revisions: RevisionEvent[];
  notifications: NotificationItem[];
  masterMessages: MasterMessage[];
  masterChatOpen: boolean;
  openMasterNonce: number;
  simulationRunning: boolean;
  onChangeDockState: (state: DockState) => void;
  onToggleSide: () => void;
  onSelectTrack: (trackId: string | null) => void;
  onEnterFullMode: (initialView?: 'org' | 'graph') => void;
  onToggleMasterChat: () => void;
  onOpenNewFeature: () => void;
  onToggleSim: () => void;
  onStepSim: () => void;
  onOpenFork: (trackId: string) => void;
  onRestoreTrack: (trackId: string) => Promise<void>;
  onRespond: (
    trackId: string,
    payload: { action: 'reply' | 'approve' | 'reject'; message?: string; selectedOption?: string }
  ) => Promise<void>;
  onMasterChat: (payload: {
    message: string;
    trackId?: string;
    selectedOption?: string;
    action?: 'reply' | 'approve' | 'reject';
  }) => Promise<void>;
}

const PRIORITY_ORDER: Record<Track['status'], number> = {
  needs_input: 0,
  review_ready: 1,
  running: 2,
  pending: 3,
  done: 4,
  superseded: 5,
};

function calcTrackProgress(trackTasks: Task[]): number {
  const active = trackTasks.filter((t) => t.status !== 'cancelled');
  if (active.length === 0) return 0;
  return Math.round(active.reduce((s, t) => s + t.progress, 0) / active.length);
}

function ringColor(status: Track['status']): string {
  if (status === 'needs_input') return 'var(--amber-accent)';
  if (status === 'review_ready' || status === 'done') return 'var(--emerald-accent)';
  if (status === 'superseded') return 'var(--text-dim)';
  return 'var(--primary)';
}

function quotaTone(pct: number): string {
  if (pct <= 25) return 'var(--rose)';
  if (pct <= 55) return 'var(--amber)';
  return 'var(--emerald)';
}

export function SideDockWidget({
  dockState,
  dockSide,
  selectedTrackId,
  milestones,
  epics,
  tracks,
  tasks,
  agents,
  departments,
  modelQuotas,
  revisions,
  notifications,
  masterMessages,
  masterChatOpen,
  openMasterNonce,
  simulationRunning,
  onChangeDockState,
  onToggleSide,
  onSelectTrack,
  onEnterFullMode,
  onToggleMasterChat,
  onOpenNewFeature,
  onToggleSim,
  onStepSim,
  onOpenFork,
  onRestoreTrack,
  onRespond,
  onMasterChat,
}: SideDockWidgetProps) {
  const [activeBookmark, setActiveBookmark] = useState<BookmarkTarget>(null);
  const [showSupersededList, setShowSupersededList] = useState(false);
  const [detailTab, setDetailTab] = useState<'plan' | 'lineage' | 'logs'>('plan');
  const [selectedOption, setSelectedOption] = useState('');
  const [replyText, setReplyText] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [collapsedDepts, setCollapsedDepts] = useState<Record<string, boolean>>({});
  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({});
  const [showAllQuotas, setShowAllQuotas] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (openMasterNonce > 0) {
      setActiveBookmark({ kind: 'master' });
    }
  }, [openMasterNonce]);

  useEffect(() => {
    if (dockState === 'expanded' && masterChatOpen) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [masterMessages.length, dockState, masterChatOpen]);

  const effectiveBookmark: BookmarkTarget = selectedTrackId
    ? { kind: 'master' }
    : activeBookmark;

  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const deptsById = new Map(departments.map((d) => [d.id, d]));
  const quotaByModel = new Map(modelQuotas.map((q) => [q.model, q]));
  const epicsById = new Map(epics.map((e) => [e.id, e]));
  const milestonesById = new Map(milestones.map((m) => [m.id, m]));
  const master = agents.find((a) => a.role === 'master') || agents[0];
  const subAgents = agents.filter((a) => a.role === 'sub');

  const orderedSubAgents = [...subAgents].sort((a, b) => {
    const da = a.departmentId || 'zzz';
    const db = b.departmentId || 'zzz';
    if (da !== db) return da.localeCompare(db);
    const aSub = a.reportsToAgentId && a.reportsToAgentId !== master?.id ? 1 : 0;
    const bSub = b.reportsToAgentId && b.reportsToAgentId !== master?.id ? 1 : 0;
    return aSub - bSub;
  });

  const unresolved = notifications.filter((n) => !n.resolved);
  const activeTracks = tracks
    .filter((t) => t.status !== 'superseded')
    .sort((a, b) => PRIORITY_ORDER[a.status] - PRIORITY_ORDER[b.status]);
  const supersededTracks = tracks
    .filter((t) => t.status === 'superseded')
    .sort((a, b) => b.version - a.version);

  const overallProgress =
    activeTracks.length === 0
      ? 0
      : Math.round(
          activeTracks.reduce(
            (sum, tr) => sum + calcTrackProgress(tasks.filter((t) => t.trackId === tr.id)),
            0
          ) / activeTracks.length
        );

  const isTucked = dockState === 'collapsed';
  const showPopover = dockState === 'expanded' && effectiveBookmark !== null;

  const openBookmark = (target: BookmarkTarget) => {
    if (target?.kind !== 'master') {
      onSelectTrack(null);
    }
    if (
      dockState === 'expanded' &&
      effectiveBookmark &&
      target &&
      effectiveBookmark.kind === target.kind &&
      (target.kind !== 'agent' ||
        (effectiveBookmark.kind === 'agent' && effectiveBookmark.agentId === target.agentId))
    ) {
      setActiveBookmark(null);
      onSelectTrack(null);
      onChangeDockState('peek');
      return;
    }
    setActiveBookmark(target);
    onChangeDockState('expanded');
  };

  const closePopover = () => {
    setActiveBookmark(null);
    onSelectTrack(null);
    onChangeDockState('peek');
  };

  const getAgentLiveSummary = (agent: Agent) => {
    const activeTrackIds = new Set(activeTracks.map((t) => t.id));
    const myTasks = tasks.filter(
      (t) => t.assignedAgentId === agent.id && activeTrackIds.has(t.trackId)
    );
    const current =
      myTasks.find((t) => t.status === 'blocked') ||
      myTasks.find((t) => t.status === 'running') ||
      myTasks.find((t) => t.status === 'todo');
    if (current) {
      return { doing: current.title, pct: current.progress, tasks: myTasks };
    }
    const done = myTasks.find((t) => t.status === 'done');
    return {
      doing: done ? `已完成：${done.title}` : AGENT_STATUS_LABEL[agent.status],
      pct: done ? 100 : 0,
      tasks: myTasks,
    };
  };

  const handleSendChat = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = chatInput.trim();
    if (!text || submitting) return;
    setChatInput('');
    setSubmitting(true);
    try {
      await onMasterChat({ message: text });
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrackAction = async (
    trackId: string,
    action: 'reply' | 'approve' | 'reject'
  ) => {
    setSubmitting(true);
    try {
      await onRespond(trackId, {
        action,
        selectedOption: selectedOption || undefined,
        message: replyText || undefined,
      });
      setSelectedOption('');
      setReplyText('');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedTrack = selectedTrackId
    ? tracks.find((t) => t.id === selectedTrackId) || null
    : null;

  const shortModelName = (m: string) => {
    if (m.includes('Opus')) return 'Opus';
    if (m.includes('Sonnet')) return 'Sonnet';
    if (m.includes('Haiku')) return 'Haiku';
    if (m.includes('Gemini 3 Pro') || m.includes('Pro')) return 'G-Pro';
    if (m.includes('Gemini 3 Flash') || m.includes('Flash')) return 'Flash';
    return m.replace('Claude ', '').replace('Gemini ', 'G-');
  };

  const compactModelLabel = (m: string) =>
    m.replace('Claude ', '').replace('Gemini 3 ', 'Gemini ');

  return (
    <div className={`bookmark-dock-root ${dockSide} ${showPopover ? 'has-popover' : ''}`}>
      {/* State 3: Compact Floating Popover beside the Bookmark Stack */}
      {showPopover && effectiveBookmark?.kind === 'master' && (
        <div className="master-popover-stack">
          <section className="bookmark-popover plan-card">
            {/* Popover A: Master Atlas -> Opens the Plan List */}
            {!selectedTrack && (
            <>
              <div className="popover-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div className="agent-avatar" style={{ background: 'var(--ink-master)' }}>
                    <Crown size={11} />
                  </div>
                  <div>
                    <strong style={{ fontSize: 13 }}>
                      {master?.name || 'Atlas'} · 工程计划列表
                    </strong>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {activeTracks.length} 条生效中 · {supersededTracks.length} 条已作废
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    className="btn"
                    style={{ padding: '4px 9px', fontSize: 11.5 }}
                    onClick={onToggleMasterChat}
                  >
                    <MessageSquare size={12} />
                    {masterChatOpen ? '收纳对话' : `与 ${master?.name || 'Atlas'} 对话`}
                    {unresolved.length > 0 && (
                      <span className="badge-attention">{unresolved.length}</span>
                    )}
                  </button>
                  <button className="btn btn-ghost" style={{ padding: 4 }} onClick={closePopover}>
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className="popover-body">
                <div className="dock-compact-list">
                  {activeTracks.map((track) => {
                    const tTasks = tasks.filter(
                      (t) => t.trackId === track.id && t.status !== 'cancelled'
                    );
                    const doneCount = tTasks.filter((t) => t.status === 'done').length;
                    const pct = calcTrackProgress(tTasks);
                    return (
                      <button
                        key={track.id}
                        className={`dock-compact-row status-${track.status}`}
                        onClick={() => {
                          setDetailTab('plan');
                          onSelectTrack(track.id);
                        }}
                      >
                        <div className="dock-compact-top">
                          <div className="dock-item-title-wrap">
                            <span className="version-pill">
                              {track.code} v{track.version}
                            </span>
                            <span className={`status-pill pill-${track.status}`}>
                              {TRACK_STATUS_LABEL[track.status]}
                            </span>
                            <span className="dock-item-title">{track.title}</span>
                          </div>
                          <span className="dock-step-badge">
                            {doneCount}/{tTasks.length} · {pct}%
                          </span>
                        </div>
                        <div className="dock-item-progress">
                          <div
                            className={`dock-item-progress-fill st-${track.status}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {supersededTracks.length > 0 && (
                  <div className="dock-superseded-mini">
                    <button
                      className="dock-superseded-toggle"
                      onClick={() => setShowSupersededList((v) => !v)}
                    >
                      {showSupersededList ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <span>已作废旧条线 ({supersededTracks.length})</span>
                    </button>
                    {showSupersededList && (
                      <div className="dock-superseded-list">
                        {supersededTracks.map((old) => (
                          <div
                            key={old.id}
                            className="dock-item superseded"
                            onClick={() => {
                              setDetailTab('lineage');
                              onSelectTrack(old.id);
                            }}
                          >
                            <div className="dock-item-top">
                              <span className="dock-item-title superseded-strike">
                                {old.code} v{old.version} · {old.title}
                              </span>
                              <button
                                className="btn"
                                style={{ padding: '2px 7px', fontSize: 10.5 }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRestoreTrack(old.id);
                                }}
                              >
                                <RotateCcw size={10} /> 恢复
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="panel-footer">
                <button className="btn btn-primary" onClick={onOpenNewFeature}>
                  <Plus size={12} />
                  主控出新功能
                </button>
              </div>
            </>
          )}

          {/* Popover A2: Selected Track Plan Detail inside Master Atlas */}
          {effectiveBookmark?.kind === 'master' && selectedTrack && (() => {
            const epic = epicsById.get(selectedTrack.epicId);
            const ms = epic ? milestonesById.get(epic.milestoneId) : undefined;
            const trackTasks = tasks
              .filter((t) => t.trackId === selectedTrack.id)
              .sort((a, b) => a.order - b.order);
            const pct = calcTrackProgress(trackTasks);
            const lineageTracks = tracks
              .filter((t) => t.lineageId === selectedTrack.lineageId)
              .sort((a, b) => a.version - b.version);
            const lineageRevisions = revisions.filter((r) =>
              lineageTracks.some((lt) => lt.id === r.newTrackId || lt.id === r.oldTrackId)
            );

            return (
              <>
                <div className="popover-header">
                  <button
                    className="btn btn-ghost"
                    style={{ padding: '3px 6px' }}
                    onClick={() => onSelectTrack(null)}
                  >
                    <ArrowLeft size={13} />
                    返回计划列表
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      className="btn btn-primary"
                      style={{ padding: '4px 9px', fontSize: 11.5 }}
                      onClick={onToggleMasterChat}
                    >
                      <MessageSquare size={12} />
                      {masterChatOpen ? '收纳对话' : `与 ${master?.name || 'Atlas'} 对话`}
                    </button>
                    <button className="btn btn-ghost" style={{ padding: 4 }} onClick={closePopover}>
                      <X size={14} />
                    </button>
                  </div>
                </div>

                <div className="dock-detail-header">
                  <div className="dock-crumb">
                    {ms ? `${ms.code} ${ms.title}` : ''} / {epic ? `${epic.code} ${epic.title}` : ''}
                  </div>
                  <div className="dock-detail-title-row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="version-pill">
                        {selectedTrack.code} · v{selectedTrack.version}
                      </span>
                      <span className={`status-pill pill-${selectedTrack.status}`}>
                        {TRACK_STATUS_LABEL[selectedTrack.status]}
                      </span>
                      <strong style={{ fontSize: 13.5 }}>{selectedTrack.title}</strong>
                    </div>
                    <ProgressRing
                      progress={pct}
                      size={20}
                      strokeWidth={2.4}
                      color={ringColor(selectedTrack.status)}
                    />
                  </div>
                </div>

                <div className="tabs">
                  <button
                    className={`tab-btn ${detailTab === 'plan' ? 'active' : ''}`}
                    onClick={() => setDetailTab('plan')}
                  >
                    具体计划与进度 ({trackTasks.length})
                  </button>
                  <button
                    className={`tab-btn ${detailTab === 'lineage' ? 'active' : ''}`}
                    onClick={() => setDetailTab('lineage')}
                  >
                    旧条线历史 ({lineageTracks.length})
                  </button>
                  <button
                    className={`tab-btn ${detailTab === 'logs' ? 'active' : ''}`}
                    onClick={() => setDetailTab('logs')}
                  >
                    日志 ({selectedTrack.logs.length})
                  </button>
                </div>

                <div className="popover-body">
                  {detailTab === 'plan' && (
                    <>
                      {selectedTrack.status === 'needs_input' && selectedTrack.pendingPrompt && (
                        <div
                          className="lineage-card"
                          style={{
                            borderColor: 'var(--amber-border)',
                            background: 'var(--amber-soft)',
                            marginBottom: 10,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                            <AlertTriangle size={14} color="var(--amber)" />
                            {selectedTrack.pendingPrompt.title}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: '4px 0 8px' }}>
                            {selectedTrack.pendingPrompt.message}
                          </div>
                          {selectedTrack.pendingPrompt.options && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 8 }}>
                              {selectedTrack.pendingPrompt.options.map((opt) => (
                                <label
                                  key={opt}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 7,
                                    padding: '5px 8px',
                                    borderRadius: 6,
                                    background: 'var(--bg-surface)',
                                    border:
                                      selectedOption === opt
                                        ? '1px solid var(--amber-accent)'
                                        : '1px solid var(--border)',
                                    cursor: 'pointer',
                                    fontSize: 11.5,
                                  }}
                                >
                                  <input
                                    type="radio"
                                    name="bmOpt"
                                    checked={selectedOption === opt}
                                    onChange={() => setSelectedOption(opt)}
                                  />
                                  <span>{opt}</span>
                                </label>
                              ))}
                            </div>
                          )}
                          <textarea
                            className="textarea"
                            rows={2}
                            placeholder="给主控 Atlas 的指令..."
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                          />
                          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                            <button
                              className="btn btn-amber"
                              disabled={submitting}
                              onClick={() => handleTrackAction(selectedTrack.id, 'reply')}
                            >
                              回复主控继续
                            </button>
                          </div>
                        </div>
                      )}

                      {selectedTrack.status === 'review_ready' && selectedTrack.pendingPrompt && (
                        <div
                          className="lineage-card"
                          style={{
                            borderColor: 'var(--emerald-border)',
                            background: 'var(--emerald-soft)',
                            marginBottom: 10,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                            <CheckCircle2 size={14} color="var(--emerald)" />
                            {selectedTrack.pendingPrompt.title}
                          </div>
                          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                            <button
                              className="btn"
                              disabled={submitting}
                              onClick={() => handleTrackAction(selectedTrack.id, 'reject')}
                            >
                              打回修改
                            </button>
                            <button
                              className="btn btn-emerald"
                              disabled={submitting}
                              onClick={() => handleTrackAction(selectedTrack.id, 'approve')}
                            >
                              验收通过
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="dock-plan-steps">
                        {trackTasks.map((task) => {
                          const assignee = agentsById.get(task.assignedAgentId);
                          return (
                            <div key={task.id} className="dock-step-row">
                              <span className={`task-status-circle st-${task.status}`}>
                                {task.status === 'done' ? (
                                  <Check size={10} />
                                ) : task.status === 'blocked' ? (
                                  '!'
                                ) : (
                                  task.order
                                )}
                              </span>
                              <div className="dock-step-body">
                                <div className="dock-step-top">
                                  <span className="dock-step-title">{task.title}</span>
                                  <span className="task-node-pct">{task.progress}%</span>
                                </div>
                                <div className="dock-step-detail">
                                  {task.outputSummary || task.detail}
                                </div>
                                <div className="dock-step-meta">
                                  <div className="progress-track" style={{ flex: 1, height: 5 }}>
                                    <div
                                      className={`progress-fill ${task.status}`}
                                      style={{ width: `${task.progress}%` }}
                                    />
                                  </div>
                                  {assignee && (
                                    <span className="assignee-chip">
                                      <span
                                        className="dot"
                                        style={{ background: assignee.avatarColor }}
                                      />
                                      {assignee.name} · {assignee.model}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {detailTab === 'lineage' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {lineageTracks.map((lt) => (
                        <div
                          key={lt.id}
                          className={`lineage-card ${lt.status === 'superseded' ? 'superseded' : ''}`}
                          style={
                            lt.id === selectedTrack.id ? { borderColor: 'var(--primary)' } : undefined
                          }
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="version-pill">v{lt.version}</span>
                              <strong style={{ fontSize: 12 }}>{lt.title}</strong>
                            </div>
                            <div style={{ display: 'flex', gap: 5 }}>
                              {lt.id !== selectedTrack.id && (
                                <button
                                  className="btn"
                                  style={{ padding: '2px 7px', fontSize: 11 }}
                                  onClick={() => onSelectTrack(lt.id)}
                                >
                                  查看
                                </button>
                              )}
                              {lt.status === 'superseded' && (
                                <button
                                  className="btn btn-amber"
                                  style={{ padding: '2px 7px', fontSize: 11 }}
                                  onClick={() => onRestoreTrack(lt.id)}
                                >
                                  <RotateCcw size={11} /> 恢复
                                </button>
                              )}
                            </div>
                          </div>
                          {lt.changeReason && (
                            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                              {lt.changeReason}
                            </div>
                          )}
                        </div>
                      ))}

                      {lineageRevisions.map((rev) => (
                        <div key={rev.id} className="lineage-card">
                          <div style={{ fontWeight: 600, fontSize: 11.5 }}>
                            v{rev.oldVersion} → v{rev.newVersion}
                          </div>
                          <div className="diff-grid">
                            {rev.addedTasks.map((t) => (
                              <div key={`a-${t}`} className="diff-add">+ {t}</div>
                            ))}
                            {rev.removedTasks.map((t) => (
                              <div key={`r-${t}`} className="diff-del">- {t}</div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {detailTab === 'logs' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      {selectedTrack.logs
                        .slice()
                        .reverse()
                        .map((log) => {
                          const a = agentsById.get(log.agentId);
                          return (
                            <div key={log.id} className="log-item">
                              <div className="log-meta">
                                <span>{a ? `${a.name} (${a.model})` : '系统'}</span>
                                <span>{new Date(log.timestamp).toLocaleTimeString()}</span>
                              </div>
                              <div>{log.message}</div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>

                <div className="panel-footer">
                  {selectedTrack.status === 'superseded' ? (
                    <button
                      className="btn btn-amber"
                      onClick={() => onRestoreTrack(selectedTrack.id)}
                    >
                      <RotateCcw size={12} />
                      恢复此旧条线
                    </button>
                  ) : (
                    <button
                      className="btn btn-primary"
                      onClick={() => onOpenFork(selectedTrack.id)}
                    >
                      <GitBranch size={12} />
                      修改计划 / 分叉新条线
                    </button>
                  )}
                </div>
              </>
            );
          })()}
          </section>

          {/* Stacked Chat Window directly underneath Atlas Plan Window */}
          {masterChatOpen && (
            <section className="bookmark-popover master-chat-subcard">
              <div className="popover-header" style={{ padding: '8px 12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <MessageSquare size={13} color="var(--accent-blue)" />
                  <strong style={{ fontSize: 12.5 }}>
                    与 {master?.name || 'Atlas'} 对话
                  </strong>
                  <span className="model-chip">{master?.model}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <button
                    className="btn btn-glass-tinted"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    disabled={submitting}
                    onClick={() => onMasterChat({ message: '汇报一下当前进度' })}
                  >
                    汇报进度
                  </button>
                  <button
                    className="btn btn-ghost"
                    style={{ padding: 3 }}
                    onClick={onToggleMasterChat}
                    title="收起对话窗口"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div className="popover-chat-list" style={{ padding: '10px 12px' }}>
                {masterMessages.map((msg) => (
                  <div key={msg.id} className={`chat-bubble ${msg.role}`}>
                    <div className="chat-meta">
                      <span>{msg.role === 'master' ? `${master?.name || 'Atlas'}（主控）` : '你'}</span>
                      <span>
                        {new Date(msg.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <div className="chat-text">{msg.content}</div>

                    {msg.role === 'master' &&
                      msg.kind === 'decision' &&
                      msg.resolved === false &&
                      msg.relatedTrackId &&
                      msg.options && (
                        <div className="chat-quick-actions">
                          {msg.options.map((opt) => (
                            <button
                              key={opt}
                              className="chat-option-btn"
                              disabled={submitting}
                              onClick={() =>
                                onMasterChat({
                                  message: '',
                                  trackId: msg.relatedTrackId,
                                  selectedOption: opt,
                                  action: 'reply',
                                })
                              }
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}

                    {msg.role === 'master' &&
                      msg.kind === 'review' &&
                      msg.resolved === false &&
                      msg.relatedTrackId && (
                        <div className="chat-quick-actions row">
                          <button
                            className="btn btn-emerald"
                            style={{ padding: '3px 9px', fontSize: 11 }}
                            disabled={submitting}
                            onClick={() =>
                              onMasterChat({
                                message: '验收通过',
                                trackId: msg.relatedTrackId,
                                action: 'approve',
                              })
                            }
                          >
                            验收通过
                          </button>
                          <button
                            className="btn btn-blue"
                            style={{ padding: '3px 9px', fontSize: 11 }}
                            onClick={() => {
                              setDetailTab('plan');
                              onSelectTrack(msg.relatedTrackId!);
                            }}
                          >
                            查看计划
                          </button>
                        </div>
                      )}
                  </div>
                ))}
                <div ref={chatEndRef} />
              </div>

              <form className="dock-chat-composer" onSubmit={handleSendChat}>
                <div className="composer-input-row">
                  <input
                    className="input"
                    placeholder={`跟 ${master?.name || 'Atlas'} 交流：下发功能、改计划或回复...`}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={submitting || !chatInput.trim()}
                  >
                    <Send size={13} />
                  </button>
                </div>
              </form>
            </section>
          )}
        </div>
      )}

      {/* Popover B: Strictly Read-Only Sub-Agent Progress Card */}
      {showPopover && effectiveBookmark?.kind === 'agent' && (() => {
            const agent = agentsById.get(effectiveBookmark.agentId);
            if (!agent) return null;
            const info = getAgentLiveSummary(agent);
            const dept = agent.departmentId ? deptsById.get(agent.departmentId) : undefined;
            const superior = agent.reportsToAgentId
              ? agentsById.get(agent.reportsToAgentId)
              : undefined;
            const quota = quotaByModel.get(agent.model);

            return (
              <section className="bookmark-popover agent-card">
                <div className="popover-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div className="agent-avatar" style={{ background: agent.avatarColor }}>
                      {agent.name.slice(0, 1)}
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 13 }}>{agent.name}</strong>
                        <span className="model-chip">{agent.model}</span>
                        <span className={`tier-pill tier-${agent.tier}`}>
                          {TIER_LABEL[agent.tier]}
                        </span>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {dept ? `${dept.name} · ` : ''}
                        {superior ? `上级：${superior.name} · ` : ''}
                        {AGENT_STATUS_LABEL[agent.status]}
                      </div>
                    </div>
                  </div>
                  <button className="btn btn-ghost" style={{ padding: 4 }} onClick={closePopover}>
                    <X size={14} />
                  </button>
                </div>

                {quota && (
                  <div className="agent-quota-bar">
                    <span>
                      剩余 {quota.remainingLabel} · 过去1h：{Math.round((quota.usageLastHourTokens || 0) / 1000)}K tok
                    </span>
                    <strong style={{ color: quotaTone(quota.remainingPct) }}>
                      {quota.remainingPct}%
                    </strong>
                  </div>
                )}

                <div className="popover-body">
                  {info.tasks.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '12px 0' }}>
                      当前无待执行小计划，等待主控 {master?.name || 'Atlas'} 调度。
                    </div>
                  ) : (
                    <div className="dock-plan-steps">
                      {info.tasks.map((task) => {
                        const tr = tracks.find((t) => t.id === task.trackId);
                        return (
                          <button
                            key={task.id}
                            className="popover-task-link"
                            onClick={() => {
                              setDetailTab('plan');
                              onSelectTrack(task.trackId);
                            }}
                          >
                            <div className="dock-step-top">
                              <span className="dock-step-title">{task.title}</span>
                              <span className="task-node-pct">{task.progress}%</span>
                            </div>
                            <div className="dock-step-detail">
                              {tr ? `${tr.code} v${tr.version} · ` : ''}
                              {task.outputSummary || task.detail}
                            </div>
                            <div className="progress-track" style={{ width: '100%', height: 5, marginTop: 6 }}>
                              <div
                                className={`progress-fill ${task.status}`}
                                style={{ width: `${task.progress}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            );
          })()}

      {/* Unified Midnight Dark-Glass Floating Panel (or Tucked 52px Rail) */}
      {isTucked ? (
        <div className="glass-dock-rail">
          <button
            className="dock-rail-icon-btn"
            onClick={() => onChangeDockState('peek')}
            title="展开主控与部门面板"
          >
            <ChevronsUpDown size={14} />
          </button>

          {master && (
            <button
              className="dock-rail-node master"
              onClick={() => {
                onChangeDockState('expanded');
                setActiveBookmark({ kind: 'master' });
              }}
              title={`${master.name} · 主控 Agent (${overallProgress}%)`}
            >
              <span className="dock-rail-badge master">
                <Crown size={13} color="#ffffff" />
              </span>
              {unresolved.length > 0 && <span className="dock-rail-dot" />}
              <span className="dock-rail-bar">
                <span
                  className="dock-rail-bar-fill blue"
                  style={{ height: `${overallProgress}%` }}
                />
              </span>
            </button>
          )}

          {departments.map((dept) => {
            const deptMembers = orderedSubAgents.filter((a) => a.departmentId === dept.id);
            const activeTrackIds = new Set(activeTracks.map((t) => t.id));
            const memberIds = new Set(deptMembers.map((m) => m.id));
            const deptTasks = tasks.filter(
              (t) =>
                memberIds.has(t.assignedAgentId) &&
                activeTrackIds.has(t.trackId) &&
                t.status !== 'cancelled'
            );
            const deptPct =
              deptTasks.length === 0
                ? 0
                : Math.round(deptTasks.reduce((s, t) => s + t.progress, 0) / deptTasks.length);
            const isReview = dept.kind === 'review';

            return (
              <button
                key={dept.id}
                className="dock-rail-node"
                onClick={() => onChangeDockState('peek')}
                title={`${dept.name} · ${deptPct}%`}
              >
                <span
                  className="dock-rail-badge"
                  style={{ background: `${dept.color}24`, color: dept.color }}
                >
                  {isReview ? <Shield size={13} /> : <Briefcase size={13} />}
                </span>
                <span className="dock-rail-bar">
                  <span
                    className="dock-rail-bar-fill"
                    style={{ height: `${deptPct}%`, background: dept.color }}
                  />
                </span>
              </button>
            );
          })}

          <div className="dock-rail-quotas" title="模型剩余额度">
            {modelQuotas.slice(0, 3).map((q, idx) => (
              <div key={q.model} className="dock-rail-qtrack">
                <div
                  className={`dock-rail-qfill q-${idx}`}
                  style={{ width: `${q.remainingPct}%` }}
                />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <aside className="glass-dock-panel">
          {/* Top Utility Strip */}
          <div className="dock-panel-topbar">
            <button
              className="dock-top-icon-btn"
              onClick={() => {
                setActiveBookmark(null);
                onSelectTrack(null);
                onChangeDockState('collapsed');
              }}
              title="收进屏幕边缘"
            >
              <ChevronsDownUp size={14} />
            </button>

            <div className="dock-top-actions">
              <button
                className={`dock-top-icon-btn ${simulationRunning ? 'is-active-amber' : ''}`}
                onClick={onToggleSim}
                title={simulationRunning ? '暂停自动推演' : '开启自动推演'}
              >
                {simulationRunning ? <Pause size={13} /> : <Play size={13} />}
              </button>
              <button
                className="dock-top-icon-btn"
                onClick={onStepSim}
                title="单步推进"
              >
                <SkipForward size={13} />
              </button>
              <button
                className="dock-top-icon-btn"
                onClick={() => onEnterFullMode('org')}
                title="全屏工作台（组织架构与路线图谱）"
              >
                <Maximize2 size={13} />
              </button>
              <button
                className="dock-top-icon-btn"
                onClick={onToggleSide}
                title={`切换贴边方向（当前：${dockSide === 'right' ? '右侧' : '左侧'}）`}
              >
                <Pin size={13} />
              </button>
            </div>
          </div>

          {/* Hero Master Agent Card */}
          {master && (
            <button
              className={`dock-master-hero ${
                effectiveBookmark?.kind === 'master' ? 'is-selected' : ''
              }`}
              onClick={() => openBookmark({ kind: 'master' })}
              title={`${master.name} · ${master.model} · 点开查看计划列表与主控对话`}
            >
              <div className="dock-master-top">
                <div className="dock-master-left">
                  <span className="dock-master-icon">
                    <Crown size={16} color="#ffffff" />
                  </span>
                  <div className="dock-master-titles">
                    <span className="dock-master-name">
                      主控 Agent
                      <span className="dock-master-sub">{master.name}</span>
                      {unresolved.length > 0 && <span className="dock-master-dot" />}
                    </span>
                  </div>
                </div>
                <div className="dock-master-right">
                  <span className="dock-master-pct">{overallProgress}%</span>
                  <ChevronRight size={14} className="dock-chevron-muted" />
                </div>
              </div>
              <div className="dock-master-progress-track">
                <div
                  className="dock-master-progress-fill"
                  style={{ width: `${overallProgress}%` }}
                />
              </div>
            </button>
          )}

          {/* Hierarchical Department -> Agent -> Task Tree */}
          <div className="dock-tree-scroll">
            {departments.map((dept) => {
              const deptMembers = orderedSubAgents.filter((a) => a.departmentId === dept.id);
              const activeTrackIds = new Set(activeTracks.map((t) => t.id));
              const memberIds = new Set(deptMembers.map((m) => m.id));
              const deptTasks = tasks.filter(
                (t) =>
                  memberIds.has(t.assignedAgentId) &&
                  activeTrackIds.has(t.trackId) &&
                  t.status !== 'cancelled'
              );
              const deptPct =
                deptTasks.length === 0
                  ? 0
                  : Math.round(deptTasks.reduce((s, t) => s + t.progress, 0) / deptTasks.length);
              const isDeptCollapsed = Boolean(collapsedDepts[dept.id]);
              const isReview = dept.kind === 'review';

              return (
                <div key={dept.id} className="dock-dept-group">
                  <button
                    className="dock-dept-header"
                    onClick={() =>
                      setCollapsedDepts((prev) => ({ ...prev, [dept.id]: !prev[dept.id] }))
                    }
                  >
                    <div className="dock-dept-left">
                      <span
                        className="dock-dept-icon"
                        style={{ background: `${dept.color}22`, color: dept.color }}
                      >
                        {isReview ? <Shield size={14} /> : <Briefcase size={14} />}
                      </span>
                      <span className="dock-dept-name">{dept.name}</span>
                    </div>
                    <div className="dock-dept-right">
                      <span className="dock-dept-pct" style={{ color: dept.color }}>
                        {deptPct}%
                      </span>
                      {isDeptCollapsed ? (
                        <ChevronRight size={14} className="dock-chevron-muted" />
                      ) : (
                        <ChevronDown size={14} className="dock-chevron-muted" />
                      )}
                    </div>
                  </button>

                  {!isDeptCollapsed && (
                    <div className="dock-dept-branch">
                      {deptMembers.map((member) => {
                        const info = getAgentLiveSummary(member);
                        const isLead = dept.leadAgentId === member.id;
                        const isExpanded = expandedAgents[member.id] ?? isLead;
                        const memberTasks = tasks
                          .filter(
                            (t) =>
                              t.assignedAgentId === member.id &&
                              activeTrackIds.has(t.trackId) &&
                              t.status !== 'cancelled'
                          )
                          .sort((a, b) => a.order - b.order);

                        return (
                          <div key={member.id} className="dock-member-branch">
                            <div className="dock-member-item">
                              <button
                                className="dock-member-row"
                                onClick={() =>
                                  setExpandedAgents((prev) => ({
                                    ...prev,
                                    [member.id]: !isExpanded,
                                  }))
                                }
                                title={`${member.name} · ${member.title} · ${member.model}`}
                              >
                                <div className="dock-member-left">
                                  <span
                                    className="dock-member-icon"
                                    style={{ background: `${dept.color}20`, color: dept.color }}
                                  >
                                    {isReview ? <Shield size={11} /> : <User size={11} />}
                                  </span>
                                  <span className="dock-member-name">{member.name}</span>
                                  <span className="dock-member-role">
                                    {member.title.split('·')[0]?.trim()}
                                  </span>
                                </div>
                                <div className="dock-member-right">
                                  <span className="dock-member-pct">{info.pct}%</span>
                                  {isExpanded ? (
                                    <ChevronUp size={13} className="dock-chevron-muted" />
                                  ) : (
                                    <ChevronRight size={13} className="dock-chevron-muted" />
                                  )}
                                </div>
                              </button>

                              {!isExpanded ? (
                                <div className="dock-member-bar-wrap">
                                  <div className="dock-member-bar-track">
                                    <div
                                      className={`dock-member-bar-fill ${
                                        isReview ? 'amber' : 'emerald'
                                      }`}
                                      style={{ width: `${info.pct}%` }}
                                    />
                                  </div>
                                </div>
                              ) : (
                                <div className="dock-task-subtree">
                                  {memberTasks.length === 0 ? (
                                    <div className="dock-task-empty">暂无进行中子任务</div>
                                  ) : (
                                    memberTasks.map((task) => {
                                      const statusLabel =
                                        task.status === 'done'
                                          ? '已完成'
                                          : task.status === 'running'
                                          ? '进行中'
                                          : task.status === 'blocked'
                                          ? '需拍板'
                                          : '待执行';

                                      return (
                                        <button
                                          key={task.id}
                                          className={`dock-task-leaf is-${task.status}`}
                                          onClick={() => {
                                            setActiveBookmark({ kind: 'master' });
                                            setDetailTab('plan');
                                            onSelectTrack(task.trackId);
                                            onChangeDockState('expanded');
                                          }}
                                          title={`${task.title} (${task.progress}%)`}
                                        >
                                          <span className="dock-task-left">
                                            <span className={`dock-task-glyph is-${task.status}`}>
                                              {task.status === 'done' ? (
                                                <Check size={9} strokeWidth={3} />
                                              ) : null}
                                            </span>
                                            <span className="dock-task-title">{task.title}</span>
                                          </span>
                                          <span className={`dock-task-pill is-${task.status}`}>
                                            {statusLabel}
                                          </span>
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            <button
              className="dock-add-btn"
              onClick={() => onEnterFullMode('org')}
            >
              <Plus size={13} />
              <span>添加 Agent / 部门</span>
            </button>
          </div>

          {/* Model Quota Footer */}
          {modelQuotas.length > 0 && (() => {
            const visibleQuotas = showAllQuotas
              ? modelQuotas
              : modelQuotas.filter((q) =>
                  ['Claude Opus 4.6', 'Claude Sonnet 4.6', 'Gemini 3 Pro'].includes(q.model)
                );
            const quotaList = visibleQuotas.length > 0 ? visibleQuotas : modelQuotas.slice(0, 3);

            return (
              <div className="dock-quota-footer">
                <div className="dock-quota-head">
                  <span>模型额度</span>
                  <button
                    className="dock-quota-info-btn"
                    onClick={() => setShowAllQuotas((v) => !v)}
                    title={showAllQuotas ? '收起全部模型' : '查看全部 5 个模型及过去 1 小时用量'}
                  >
                    <Info size={13} />
                  </button>
                </div>

                <div className="dock-quota-rows">
                  {quotaList.map((q) => {
                    const tone = q.model.includes('Opus')
                      ? 'blue'
                      : q.model.includes('Sonnet')
                      ? 'purple'
                      : q.model.includes('Gemini')
                      ? 'green'
                      : 'amber';
                    const displayLabel = showAllQuotas
                      ? compactModelLabel(q.model)
                      : q.model.includes('Opus')
                      ? 'Claude Opus'
                      : q.model.includes('Sonnet')
                      ? 'Claude Sonnet'
                      : q.model.includes('Gemini')
                      ? 'Gemini 3 Pro'
                      : shortModelName(q.model);

                    return (
                      <div
                        key={q.model}
                        className="dock-quota-item-wrap"
                        title={`${q.model}: 剩余 ${q.remainingPct}% · 过去1h ${Math.round(
                          (q.usageLastHourTokens || 0) / 1000
                        )}K tok / ${q.usageLastHourCalls}次`}
                      >
                        <div className="dock-quota-row">
                          <span className="dock-quota-name">
                            {q.model.includes('Gemini') ? (
                              <Sparkles size={12} className="q-ico green" />
                            ) : q.model.includes('Opus') ? (
                              <Cpu size={12} className="q-ico blue" />
                            ) : (
                              <Sparkles size={12} className="q-ico purple" />
                            )}
                            <span>{displayLabel}</span>
                          </span>
                          <div className="dock-quota-bar-track">
                            <div
                              className={`dock-quota-bar-fill ${tone}`}
                              style={{ width: `${q.remainingPct}%` }}
                            />
                          </div>
                          <span className="dock-quota-pct">{q.remainingPct}%</span>
                        </div>
                        {showAllQuotas && (
                          <div className="dock-quota-1h">
                            1h {Math.round((q.usageLastHourTokens || 0) / 1000)}K tok ·{' '}
                            {q.usageLastHourCalls}次 · {q.resetLabel}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </aside>
      )}
    </div>
  );
}
