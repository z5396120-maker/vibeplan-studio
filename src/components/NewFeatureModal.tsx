import { useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { Milestone } from '../types';

interface NewFeatureModalProps {
  open: boolean;
  milestones: Milestone[];
  onClose: () => void;
  onSubmit: (payload: {
    prompt: string;
    milestoneId: string;
    autoSpawnSubAgent: boolean;
  }) => Promise<void>;
}

export function NewFeatureModal({
  open,
  milestones,
  onClose,
  onSubmit,
}: NewFeatureModalProps) {
  const [prompt, setPrompt] = useState('');
  const [milestoneId, setMilestoneId] = useState(milestones[0]?.id || '');
  const [autoSpawnSubAgent, setAutoSpawnSubAgent] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit({
        prompt: prompt.trim(),
        milestoneId: milestoneId || milestones[0]?.id,
        autoSpawnSubAgent,
      });
      setPrompt('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="overlay center" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={16} color="var(--text)" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>主控 Agent 出新功能与拆解计划</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                主控 Atlas 将生成大计划、初始执行条线与小计划，并按智能等级指派给 Sub-Agent
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          <div className="form-field">
            <label className="form-label">挂载到哪个大标题（Milestone）</label>
            <select
              className="select"
              value={milestoneId || milestones[0]?.id || ''}
              onChange={(e) => setMilestoneId(e.target.value)}
            >
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} · {m.title}
                </option>
              ))}
            </select>
          </div>

          <div className="form-field">
            <label className="form-label">功能需求描述 *</label>
            <textarea
              className="textarea"
              rows={4}
              placeholder="例如：新增工单 SLA 超时预警与飞书/钉钉群机器人自动催办功能，支持按优先级配置阈值。"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              required
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoSpawnSubAgent}
              onChange={(e) => setAutoSpawnSubAgent(e.target.checked)}
            />
            同时由主控派生 1 个新的专项 Sub-Agent 加入团队协同执行
          </label>
        </div>

        <div className="panel-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? '主控规划中...' : '下发给主控生成计划'}
          </button>
        </div>
      </form>
    </div>
  );
}
