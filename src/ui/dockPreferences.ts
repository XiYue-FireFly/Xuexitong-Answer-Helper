import { useSyncExternalStore } from 'react';

export type DockEdge = 'left' | 'right' | 'bottom' | 'top';
export type DockCollapseAnchor =
  | 'auto'
  | 'top-left' | 'top-center' | 'top-right'
  | 'center-left' | 'center-right'
  | 'bottom-left' | 'bottom-center' | 'bottom-right'
  | 'custom';

export type DockCollapseOffset = { xRatio: number; yRatio: number };

export type DockPreferences = {
  edge: DockEdge;
  glass: 'ultra' | 'standard';
  autoCollapse: boolean;
  collapseAnchor: DockCollapseAnchor;
  collapseOffset: DockCollapseOffset;
};

export const DOCK_PREFERENCES_KEY = 'studypilot_dock_ui_v1';

export const DOCK_EDGES: readonly DockEdge[] = ['left', 'right', 'bottom', 'top'] as const;

export const DOCK_COLLAPSE_ANCHORS: readonly DockCollapseAnchor[] = [
  'auto',
  'top-left', 'top-center', 'top-right',
  'center-left', 'center-right',
  'bottom-left', 'bottom-center', 'bottom-right',
  'custom',
] as const;

export const DEFAULT_DOCK_COLLAPSE_OFFSET: Readonly<DockCollapseOffset> = { xRatio: 0, yRatio: 1 };

export const DEFAULT_DOCK_PREFERENCES: Readonly<DockPreferences> = {
  edge: 'bottom',
  glass: 'ultra',
  autoCollapse: true,
  collapseAnchor: 'auto',
  collapseOffset: { ...DEFAULT_DOCK_COLLAPSE_OFFSET },
};

function clampRatio(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.round(Math.max(0, Math.min(1, raw)) * 10000) / 10000;
}

export function sanitizeCollapseOffset(
  raw: unknown,
  fallback: DockCollapseOffset = DEFAULT_DOCK_COLLAPSE_OFFSET
): DockCollapseOffset {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      xRatio: clampRatio(fallback.xRatio, DEFAULT_DOCK_COLLAPSE_OFFSET.xRatio),
      yRatio: clampRatio(fallback.yRatio, DEFAULT_DOCK_COLLAPSE_OFFSET.yRatio),
    };
  }
  const candidate = raw as Record<string, unknown>;
  return {
    xRatio: clampRatio(candidate.xRatio, clampRatio(fallback.xRatio, DEFAULT_DOCK_COLLAPSE_OFFSET.xRatio)),
    yRatio: clampRatio(candidate.yRatio, clampRatio(fallback.yRatio, DEFAULT_DOCK_COLLAPSE_OFFSET.yRatio)),
  };
}

export function sanitizeDockPreferences(
  raw: unknown,
  fallback: DockPreferences = DEFAULT_DOCK_PREFERENCES
): DockPreferences {
  const safeFallback: DockPreferences = {
    edge: DOCK_EDGES.includes(fallback.edge) ? fallback.edge : DEFAULT_DOCK_PREFERENCES.edge,
    glass: fallback.glass === 'standard' ? 'standard' : 'ultra',
    autoCollapse: typeof fallback.autoCollapse === 'boolean' ? fallback.autoCollapse : true,
    collapseAnchor: DOCK_COLLAPSE_ANCHORS.includes(fallback.collapseAnchor)
      ? fallback.collapseAnchor
      : DEFAULT_DOCK_PREFERENCES.collapseAnchor,
    collapseOffset: sanitizeCollapseOffset(fallback.collapseOffset, DEFAULT_DOCK_COLLAPSE_OFFSET),
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return safeFallback;
  const value = raw as Record<string, unknown>;
  return {
    edge: DOCK_EDGES.includes(value.edge as DockEdge) ? (value.edge as DockEdge) : safeFallback.edge,
    glass: value.glass === 'standard' ? 'standard' : value.glass === 'ultra' ? 'ultra' : safeFallback.glass,
    autoCollapse: typeof value.autoCollapse === 'boolean' ? value.autoCollapse : safeFallback.autoCollapse,
    collapseAnchor: DOCK_COLLAPSE_ANCHORS.includes(value.collapseAnchor as DockCollapseAnchor)
      ? (value.collapseAnchor as DockCollapseAnchor)
      : safeFallback.collapseAnchor,
    collapseOffset: sanitizeCollapseOffset(value.collapseOffset, safeFallback.collapseOffset),
  };
}

const listeners = new Set<() => void>();

function read(storage?: Storage | null): DockPreferences {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return sanitizeDockPreferences(null);
  try {
    const raw = target.getItem(DOCK_PREFERENCES_KEY);
    if (!raw) return sanitizeDockPreferences(null);
    return sanitizeDockPreferences(JSON.parse(raw));
  } catch {
    return sanitizeDockPreferences(null);
  }
}

let current = read();

export function getDockPreferencesSnapshot(): DockPreferences {
  return current;
}

export function reloadDockPreferences(storage?: Storage | null): DockPreferences {
  current = read(storage);
  listeners.forEach(listener => listener());
  return current;
}

export function updateDockPreferences(
  patch: Partial<DockPreferences>,
  storage?: Storage | null
): DockPreferences {
  const merged = patch && typeof patch === 'object' && !Array.isArray(patch)
    ? {
      ...current,
      ...patch,
      collapseOffset: patch.collapseOffset !== undefined
        ? sanitizeCollapseOffset(patch.collapseOffset, current.collapseOffset)
        : current.collapseOffset,
    }
    : current;
  current = sanitizeDockPreferences(merged, current);
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (target) {
    try {
      target.setItem(DOCK_PREFERENCES_KEY, JSON.stringify(current));
    } catch {
      /* Still usable for this session when storage rejects writes. */
    }
  }
  listeners.forEach(listener => listener());
  return current;
}

export function resetDockCollapsePosition(storage?: Storage | null): DockPreferences {
  return updateDockPreferences({
    collapseAnchor: DEFAULT_DOCK_PREFERENCES.collapseAnchor,
    collapseOffset: { ...DEFAULT_DOCK_COLLAPSE_OFFSET },
  }, storage);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', event => {
    if (event.key === DOCK_PREFERENCES_KEY || event.key === null) {
      reloadDockPreferences();
    }
  });
}

export function useDockPreferences() {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    () => current
  );
}
