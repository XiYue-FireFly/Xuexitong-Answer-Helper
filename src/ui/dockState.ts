import type { DockCollapseAnchor, DockCollapseOffset, DockEdge } from './dockPreferences';

export type DockState = { collapsed: boolean; running: boolean; travel: number };
export type DockEvent = { type: 'scroll'; y: number; delta: number; panelOpen: boolean }
  | { type: 'running'; value: boolean } | { type: 'expand' };
export type DockArea = { x: number; y: number; width: number; height: number };
export type DockRect = { left: number; top: number; width: number; height: number };
export type DockCollapsePosition = {
  anchor?: DockCollapseAnchor;
  offset?: DockCollapseOffset;
};

export const initialDockState: DockState = { collapsed: false, running: false, travel: 0 };

export function dockReducer(state: DockState, event: DockEvent): DockState {
  if (event.type === 'running') return state.running === event.value ? state
    : { collapsed: event.value, running: event.value, travel: 0 };
  if (event.type === 'expand') return { ...state, collapsed: false, travel: 0 };
  if (state.running || event.panelOpen || !Number.isFinite(event.y) || !Number.isFinite(event.delta)) return state;
  if (event.y <= 8) return state.collapsed || state.travel ? { ...state, collapsed: false, travel: 0 } : state;
  const travel = event.delta > 0 ? state.travel + Math.min(80, event.delta) : 0;
  return { ...state, travel, collapsed: state.collapsed || (event.y > 48 && travel >= 28) };
}

function safeFinite(value: number, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clampRatio(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function safeAreaMetrics(area: DockArea, capsuleWidth: number, capsuleHeight: number) {
  const margin = 14;
  const areaX = safeFinite(area.x, 0);
  const areaY = safeFinite(area.y, 0);
  const areaW = Math.max(0, safeFinite(area.width, 0));
  const areaH = Math.max(0, safeFinite(area.height, 0));
  const w = Math.min(areaW, Math.max(0, safeFinite(capsuleWidth, 0)));
  const h = Math.min(areaH, Math.max(0, safeFinite(capsuleHeight, 0)));
  const marginX = Math.max(0, Math.min(margin, (areaW - w) / 2));
  const marginY = Math.max(0, Math.min(margin, (areaH - h) / 2));
  const minX = areaX + marginX;
  const maxX = Math.max(minX, areaX + areaW - marginX - w);
  const minY = areaY + marginY;
  const maxY = Math.max(minY, areaY + areaH - marginY - h);
  return { areaX, areaY, areaW, areaH, w, h, marginX, marginY, minX, maxX, minY, maxY };
}

export function anchorToCollapseOffset(
  anchor: DockCollapseAnchor,
  edge: DockEdge,
  currentOffset?: DockCollapseOffset
): DockCollapseOffset {
  switch (anchor) {
    case 'top-left': return { xRatio: 0, yRatio: 0 };
    case 'top-center': return { xRatio: 0.5, yRatio: 0 };
    case 'top-right': return { xRatio: 1, yRatio: 0 };
    case 'center-left': return { xRatio: 0, yRatio: 0.5 };
    case 'center-right': return { xRatio: 1, yRatio: 0.5 };
    case 'bottom-left': return { xRatio: 0, yRatio: 1 };
    case 'bottom-center': return { xRatio: 0.5, yRatio: 1 };
    case 'bottom-right': return { xRatio: 1, yRatio: 1 };
    case 'custom': return {
      xRatio: clampRatio(currentOffset?.xRatio, 0),
      yRatio: clampRatio(currentOffset?.yRatio, 1),
    };
    case 'auto':
    default:
      return {
        xRatio: edge === 'right' ? 1 : 0,
        yRatio: edge === 'top' ? 0 : 1,
      };
  }
}

export function clampCollapsedPosition(
  left: number,
  top: number,
  width: number,
  height: number,
  area: DockArea
): DockRect {
  const m = safeAreaMetrics(area, width, height);
  return {
    left: Math.max(m.minX, Math.min(m.maxX, safeFinite(left, m.minX))),
    top: Math.max(m.minY, Math.min(m.maxY, safeFinite(top, m.maxY))),
    width: m.w,
    height: m.h,
  };
}

export function pointToCollapseOffset(
  left: number,
  top: number,
  width: number,
  height: number,
  area: DockArea
): DockCollapseOffset {
  const m = safeAreaMetrics(area, width, height);
  const spanX = m.maxX - m.minX;
  const spanY = m.maxY - m.minY;
  const clampedX = Math.max(m.minX, Math.min(m.maxX, safeFinite(left, m.minX)));
  const clampedY = Math.max(m.minY, Math.min(m.maxY, safeFinite(top, m.maxY)));
  return {
    xRatio: spanX > 0 ? Math.round(((clampedX - m.minX) / spanX) * 10000) / 10000 : 0,
    yRatio: spanY > 0 ? Math.round(((clampedY - m.minY) / spanY) * 10000) / 10000 : 1,
  };
}

export function dockBounds(
  edge: DockEdge,
  collapsed: boolean,
  count: number,
  area: DockArea,
  collapsePos?: DockCollapsePosition
): DockRect {
  const margin = 14, cross = 62;
  const areaX = safeFinite(area.x, 0);
  const areaY = safeFinite(area.y, 0);
  const areaW = Math.max(0, safeFinite(area.width, 0));
  const areaH = Math.max(0, safeFinite(area.height, 0));
  const vertical = edge === 'left' || edge === 'right';

  if (collapsed) {
    const m = safeAreaMetrics({ x: areaX, y: areaY, width: areaW, height: areaH }, cross, cross);
    const anchor = collapsePos?.anchor || 'auto';
    const ratio = anchorToCollapseOffset(anchor, edge, collapsePos?.offset);
    const x = m.minX + (m.maxX - m.minX) * ratio.xRatio;
    const y = m.minY + (m.maxY - m.minY) * ratio.yRatio;
    return { left: x, top: y, width: m.w, height: m.h };
  }

  const marginX = Math.min(margin, areaW / 2);
  const marginY = Math.min(margin, areaH / 2);
  const width = Math.max(0, areaW - marginX * 2);
  const height = Math.max(0, areaH - marginY * 2);
  const safeCount = Math.max(1, Math.floor(safeFinite(count, 1)));
  const length = Math.min(safeCount * 86 + 10, vertical ? height : width);
  const w = Math.min(width, vertical ? cross : length);
  const h = Math.min(height, !vertical ? cross : length);
  const x = edge === 'right'
    ? areaX + areaW - marginX - w
    : vertical
      ? areaX + marginX
      : areaX + (areaW - w) / 2;
  const y = edge === 'top'
    ? areaY + marginY
    : !vertical
      ? areaY + areaH - marginY - h
      : areaY + (areaH - h) / 2;
  return { left: x, top: y, width: w, height: h };
}
