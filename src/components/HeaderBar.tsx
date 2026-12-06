import { Bell, Download, GitBranch, PanelRight, Pause, Play, Plus, SkipForward } from 'lucide-react';
import { api } from '../api';
import type { ViewMode } from './AgentRoster';

interface HeaderBarProps {
  activeView: ViewMode;
  totalTracks: number;
  supersededCount: number;
  showSuperseded: boolean;
  onToggleSuperseded: () => void;
  unreadInboxCount: number;
  simulationRunning: boolean;
  onToggleSim: () => void;
  onStepSim: () => void;
  onOpenNewFeature: () => void;
  onOpenInbox: () => void;
  onEnterDockMode: () => void;
}

const VIEW_TITLES: Record<ViewMode, string> = {
  org: '组织架构图',
  graph: '路线图谱 · 详细计划与进度',
};

export function HeaderBar({
  activeView,
  totalTracks,
  supersededCount,
  showSuperseded,
  onToggleSuperseded,
  unreadInboxCount,
  simulationRunning,
  onToggleSim,
  onStepSim,
  onOpenNewFeature,
  onOpenInbox,
  onEnterDockMode,
}: HeaderBarProps) {
  return (
    <header className="header-bar">
      <div className="header-left">
        <span className="header-view-title">{VIEW_TITLES[activeView]}</span>
        <span className="header-stats">
          {totalTracks} 条线 · {supersededCount} 条已作废
        </span>
      </div>

      <div className="header-right">
        {activeView === 'graph' && (
          <button
            className={`toggle-chip ${showSuperseded ? 'active' : ''}`}
            onClick={onToggleSuperseded}
            title="显示或隐藏已作废的历史分支条线"
          >
            <GitBranch size={13} />
            作废分支 ({supersededCount})
          </button>
        )}

        <div className="sim-group">
          <button className="btn" onClick={onToggleSim} title="自动推进运行中的子任务">
            {simulationRunning ? <Pause size={13} /> : <Play size={13} />}
            {simulationRunning ? '暂停' : '推演'}
          </button>
          <button className="btn" onClick={onStepSim} title="手动推进一个执行步长">
            <SkipForward size={13} />
            单步
          </button>
        </div>

        <a
          className="btn"
          href={api.exportMarkdownUrl}
          download="vibeplan-roadmap.md"
          title="导出当前工程路线图为 Markdown"
        >
          <Download size={13} />
          导出 MD
        </a>

        <button className="btn" onClick={onOpenInbox}>
          <Bell size={13} />
          待处理
          {unreadInboxCount > 0 && (
            <span className="badge-attention">{unreadInboxCount}</span>
          )}
        </button>

        <button className="btn btn-primary" onClick={onOpenNewFeature}>
          <Plus size={13} />
          新功能
        </button>

        <button
          className="btn"
          onClick={onEnterDockMode}
          title="收进屏幕侧面为极简书签浮窗"
        >
          <PanelRight size={13} />
          侧边模式
        </button>
      </div>
    </header>
  );
}
