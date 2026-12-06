import { useState } from 'react';
import { X } from 'lucide-react';
import type { Agent, Department, ModelTier } from '../types';

interface SpawnAgentModalProps {
  open: boolean;
  departments: Department[];
  agents: Agent[];
  onClose: () => void;
  onSubmit: (payload: {
    name: string;
    title: string;
    model: string;
    tier: ModelTier;
    departmentId?: string;
    reportsToAgentId?: string;
  }) => Promise<void>;
}

const PRESET_MODELS: Record<ModelTier, string[]> = {
  flagship: ['Claude Opus 4.6', 'GPT-5.2 Pro', 'Gemini 3 Ultra'],
  balanced: ['Claude Sonnet 4.6', 'Gemini 3 Pro', 'GPT-5'],
  fast: ['Gemini 3 Flash', 'Claude Haiku 4.5', 'GPT-4o-mini'],
};

export function SpawnAgentModal({
  open,
  departments,
  agents,
  onClose,
  onSubmit,
}: SpawnAgentModalProps) {
  const [name, setName] = useState('');
  const [title, setTitle] = useState('专项执行 Sub-Agent');
  const [tier, setTier] = useState<ModelTier>('balanced');
  const [model, setModel] = useState(PRESET_MODELS.balanced[0]);
  const [departmentId, setDepartmentId] = useState(departments[0]?.id || '');
  const [reportsToAgentId, setReportsToAgentId] = useState(agents[0]?.id || '');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleTierChange = (nextTier: ModelTier) => {
    setTier(nextTier);
    setModel(PRESET_MODELS[nextTier][0]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit({
        name: name.trim(),
        title,
        model,
        tier,
        departmentId: departmentId || departments[0]?.id,
        reportsToAgentId: reportsToAgentId || agents[0]?.id,
      });
      setName('');
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="overlay center" onClick={onClose}>
      <form
        className="modal"
        style={{ width: 'min(480px, 95vw)' }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="panel-header">
          <div style={{ fontWeight: 700, fontSize: 15 }}>派生新的 Sub-Agent 工作人员</div>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="panel-body">
          <div className="form-field">
            <label className="form-label">Agent 名字 *</label>
            <input
              className="input"
              placeholder="例如：Vega / Echo / Sentinel"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="form-field">
              <label className="form-label">所属部门</label>
              <select
                className="select"
                value={departmentId || departments[0]?.id || ''}
                onChange={(e) => setDepartmentId(e.target.value)}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label className="form-label">直属上级</label>
              <select
                className="select"
                value={reportsToAgentId || agents[0]?.id || ''}
                onChange={(e) => setReportsToAgentId(e.target.value)}
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}（{a.title}）
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-field">
            <label className="form-label">职责定位</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="form-field">
            <label className="form-label">智能程度分级</label>
            <select
              className="select"
              value={tier}
              onChange={(e) => handleTierChange(e.target.value as ModelTier)}
            >
              <option value="flagship">旗舰推理（复杂架构 / 疑难排错）</option>
              <option value="balanced">均衡主力（前后端主力编码）</option>
              <option value="fast">轻量高速（单测 / 文档 / 扫描）</option>
            </select>
          </div>

          <div className="form-field">
            <label className="form-label">绑定模型名称</label>
            <input
              className="input"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              list="model-presets"
            />
            <datalist id="model-presets">
              {PRESET_MODELS[tier].map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
        </div>

        <div className="panel-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? '创建中...' : '确认派生'}
          </button>
        </div>
      </form>
    </div>
  );
}
