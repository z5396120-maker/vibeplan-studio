import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { Agent, Task, Track } from '../types';

interface ForkTrackModalProps {
  track: Track | null;
  tasks: Task[];
  agents: Agent[];
  onClose: () => void;
  onSubmit: (
    trackId: string,
    payload: {
      title: string;
      description: string;
      changeReason: string;
      tasks: Array<{ title: string; detail: string; assignedAgentId: string }>;
    }
  ) => Promise<void>;
}

export function ForkTrackModal({
  track,
  tasks,
  agents,
  onClose,
  onSubmit,
}: ForkTrackModalProps) {
  const initialTasks = track
    ? tasks
        .filter((t) => t.trackId === track.id)
        .sort((a, b) => a.order - b.order)
        .map((t) => ({
          title: t.title,
          detail: t.detail,
          assignedAgentId: t.assignedAgentId,
        }))
    : [];

  const [title, setTitle] = useState(
    track ? `${track.title.replace(/方案 v\d+：/, '')}` : ''
  );
  const [description, setDescription] = useState(track?.description || '');
  const [changeReason, setChangeReason] = useState('');
  const [draftTasks, setDraftTasks] = useState(initialTasks);
  const [submitting, setSubmitting] = useState(false);

  if (!track) return null;

  const subAgents = agents.filter((a) => a.role === 'sub');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changeReason.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit(track.id, {
        title: title.trim() || `${track.title} (修订)`,
        description,
        changeReason: changeReason.trim(),
        tasks: draftTasks.filter((t) => t.title.trim()),
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="overlay center" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="panel-header">
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>
              修改计划并分叉新条线（{track.code} v{track.version} → v{track.version + 1}）
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              提交后将保留当前 v{track.version} 作为已作废历史快照，并生成新的条线继续执行
            </div>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          <div className="form-field">
            <label className="form-label">新条线标题</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label">变更原因（将写入历史溯源记录）*</label>
            <input
              className="input"
              placeholder="例如：原方案性能不足 / 需求调整为支持多租户隔离"
              value={changeReason}
              onChange={(e) => setChangeReason(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label">新条线说明</label>
            <textarea
              className="textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="form-field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label className="form-label">小计划拆解与 Sub-Agent 分配</label>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px' }}
                onClick={() =>
                  setDraftTasks([
                    ...draftTasks,
                    {
                      title: '新增子任务',
                      detail: '',
                      assignedAgentId: subAgents[0]?.id || agents[0]?.id || '',
                    },
                  ])
                }
              >
                <Plus size={12} />
                添加小计划
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {draftTasks.map((task, idx) => (
                <div
                  key={idx}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 190px 30px',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <input
                    className="input"
                    value={task.title}
                    onChange={(e) => {
                      const next = [...draftTasks];
                      next[idx] = { ...next[idx], title: e.target.value };
                      setDraftTasks(next);
                    }}
                    placeholder="小计划标题"
                  />
                  <select
                    className="select"
                    value={task.assignedAgentId}
                    onChange={(e) => {
                      const next = [...draftTasks];
                      next[idx] = { ...next[idx], assignedAgentId: e.target.value };
                      setDraftTasks(next);
                    }}
                  >
                    {subAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.model})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: 4 }}
                    onClick={() =>
                      setDraftTasks(draftTasks.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="panel-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? '分叉中...' : '确认作废旧线并生成新条线'}
          </button>
        </div>
      </form>
    </div>
  );
}
