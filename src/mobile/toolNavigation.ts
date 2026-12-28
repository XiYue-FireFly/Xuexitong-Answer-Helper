import { BookOpen, Bug, Coins, GraduationCap, History, type LucideIcon } from 'lucide-react';
import type { MobileToolTab } from '../components/MobileToolDock';

export const MOBILE_MORE_TOOLS: ReadonlyArray<readonly [MobileToolTab, string, LucideIcon]> = [
  ['tokens', 'Token 用量', Coins],
  ['history', '运行记录', History],
  ['bugs', '错误报告', Bug],
  ['tutorial', '使用教程', BookOpen],
  ['chapter', '章节学习', GraduationCap],
];

export function isMobileMoreTool(value: unknown): value is MobileToolTab {
  return MOBILE_MORE_TOOLS.some(([tab]) => tab === value) || value === 'settings';
}

export function mobileToolHeading(tab: MobileToolTab) {
  return MOBILE_MORE_TOOLS.find(([value]) => value === tab)?.[1] || '';
}

export function openMobileTool(tab: MobileToolTab) {
  window.dispatchEvent(new CustomEvent('studypilot:open-tool', { detail: tab }));
}
