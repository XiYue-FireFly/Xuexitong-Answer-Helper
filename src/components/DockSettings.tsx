import {
  ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine,
  BookOpen, Bug, Coins, History, RotateCcw,
} from 'lucide-react';
import {
  resetDockCollapsePosition,
  updateDockPreferences,
  useDockPreferences,
  type DockCollapseAnchor,
  type DockEdge,
} from '../ui/dockPreferences';
import { anchorToCollapseOffset } from '../ui/dockState';

const COLLAPSE_ANCHOR_OPTIONS: readonly [DockCollapseAnchor, string][] = [
  ['auto', '跟随抽屉'],
  ['top-left', '左上角'],
  ['top-center', '顶部居中'],
  ['top-right', '右上角'],
  ['center-left', '左侧居中'],
  ['center-right', '右侧居中'],
  ['bottom-left', '左下角'],
  ['bottom-center', '底部居中'],
  ['bottom-right', '右下角'],
  ['custom', '自定义'],
];

export function DockSettings() {
  const preferences = useDockPreferences();
  const mobile = (window as any).Capacitor?.getPlatform?.() === 'android';
  const activeOffset = anchorToCollapseOffset(
    preferences.collapseAnchor,
    preferences.edge,
    preferences.collapseOffset
  );
  const xPercent = Math.round(activeOffset.xRatio * 100);
  const yPercent = Math.round(activeOffset.yRatio * 100);

  const selectAnchor = (anchor: DockCollapseAnchor) => {
    if (anchor === 'custom') {
      updateDockPreferences({
        collapseAnchor: 'custom',
        collapseOffset: activeOffset,
      });
      return;
    }
    updateDockPreferences({
      collapseAnchor: anchor,
      collapseOffset: anchor === 'auto'
        ? { xRatio: 0, yRatio: 1 }
        : anchorToCollapseOffset(anchor, preferences.edge, preferences.collapseOffset),
    });
  };

  return <section className="glass-panel dock-settings" aria-label="工具栏外观">
    <h5>工具栏与液态玻璃</h5>
    <p>选择抽屉位置。下滑网页时平滑收为答题按钮，回到顶部自动展开；自动答题期间收起，结束后展开。</p>
    <div className="dock-settings__edges" role="group" aria-label="工具栏位置">
      {([['left', '左侧抽屉', ArrowLeftToLine], ['right', '右侧抽屉', ArrowRightToLine],
        ['bottom', '底部抽屉', ArrowDownToLine], ['top', '上部抽屉', ArrowUpToLine]] as const).map(([edge, label, Icon]) =>
        <button type="button" key={edge} aria-pressed={preferences.edge === edge} onClick={() => updateDockPreferences({ edge: edge as DockEdge })}>
          <Icon size={19} aria-hidden="true" /><span>{label}</span>
        </button>)}
    </div>
    <div className="dock-settings__quality" role="group" aria-label="液态玻璃效果">
      {(['standard', 'ultra'] as const).map(glass => <button type="button" key={glass} aria-pressed={preferences.glass === glass}
        onClick={() => updateDockPreferences({ glass })}>{glass === 'ultra' ? '极致 · 实时折射' : '标准 · 柔和玻璃'}</button>)}
    </div>
    <label className="dock-settings__toggle"><input type="checkbox" checked={preferences.autoCollapse}
      onChange={event => updateDockPreferences({ autoCollapse: event.target.checked })} />下滑网页时自动收起</label>

    <div className="dock-settings__collapse">
      <div className="dock-settings__collapse-header">
        <h6>收缩悬浮球位置</h6>
        <button
          type="button"
          className="dock-settings__reset-btn"
          data-dock-action="reset-collapse-pos"
          aria-label="重置收缩位置为默认"
          onClick={() => resetDockCollapsePosition()}
        >
          <RotateCcw size={14} aria-hidden="true" /><span>一键重置</span>
        </button>
      </div>
      <div className="dock-settings__collapse-grid" role="group" aria-label="收缩悬浮球方位选择">
        {COLLAPSE_ANCHOR_OPTIONS.map(([anchor, label]) => (
          <button
            type="button"
            key={anchor}
            data-dock-collapse-anchor={anchor}
            aria-pressed={preferences.collapseAnchor === anchor}
            onClick={() => selectAnchor(anchor)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="dock-settings__collapse-sliders">
        <div className="dock-settings__slider-row">
          <label htmlFor="dock-collapse-x-ratio">水平位置（左 → 右）<span>{xPercent}%</span></label>
          <input
            id="dock-collapse-x-ratio"
            type="range"
            min={0}
            max={100}
            step={1}
            value={xPercent}
            aria-label="收缩悬浮球水平位置比例"
            aria-valuetext={`${xPercent}%`}
            data-dock-control="collapse-x-ratio"
            onChange={event => {
              const xRatio = Math.max(0, Math.min(1, Number(event.target.value) / 100));
              updateDockPreferences({
                collapseAnchor: 'custom',
                collapseOffset: { xRatio, yRatio: activeOffset.yRatio },
              });
            }}
          />
        </div>
        <div className="dock-settings__slider-row">
          <label htmlFor="dock-collapse-y-ratio">垂直位置（上 → 下）<span>{yPercent}%</span></label>
          <input
            id="dock-collapse-y-ratio"
            type="range"
            min={0}
            max={100}
            step={1}
            value={yPercent}
            aria-label="收缩悬浮球垂直位置比例"
            aria-valuetext={`${yPercent}%`}
            data-dock-control="collapse-y-ratio"
            onChange={event => {
              const yRatio = Math.max(0, Math.min(1, Number(event.target.value) / 100));
              updateDockPreferences({
                collapseAnchor: 'custom',
                collapseOffset: { xRatio: activeOffset.xRatio, yRatio },
              });
            }}
          />
        </div>
      </div>
    </div>

    <p>收起后点击“答题”或按回车键展开工具栏，也可直接按住“答题”悬浮球拖动摆放自定义位置；再次点击可打开答题页。系统开启“减少动态效果”时缩短过渡。</p>
    {mobile && <><h5>更多工具</h5><div className="dock-settings__edges" role="group" aria-label="更多工具">
      {([['tokens', 'Token 用量', Coins], ['history', '运行记录', History], ['bugs', '错误报告', Bug], ['tutorial', '使用教程', BookOpen]] as const)
        .map(([tab, label, Icon]) => <button type="button" key={tab} onClick={() => window.dispatchEvent(new CustomEvent('studypilot:open-tool', { detail: tab }))}>
          <Icon size={19} aria-hidden="true" /><span>{label}</span></button>)}
    </div></>}
  </section>;
}
