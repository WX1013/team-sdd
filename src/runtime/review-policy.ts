import { markdownSections, visibleMarkdown } from '../markdown/structure.js';
import type { Activity } from './next-context.js';

/**
 * Single source of truth for the mandatory independent review contract.
 *
 * The reviewed Spec Pack states the requirement in its approved Constraints text, the
 * execution instructions repeat it, and the Check Gate verifies that the review record is
 * complete. Core cannot observe host subagent dispatch, so every layer records only what it
 * can actually prove.
 */
export const independentReviewClause = '独立审查：本 Spec 实现与运行验证完成后，必须由独立子智能体集中审查需求符合性与代码质量；实现者自查不替代。审查版本、范围、结果与复审处理记录在 check.md。';


export const independentReviewSection = 'Independent Review';

export const independentReviewFields = ['Reviewer', 'Reviewed Version', 'Scope', 'Dispatch', 'Re-review'] as const;

export const independentReviewActivities: readonly Activity[] = ['CODE', 'CHECK'];

export function requiresIndependentReview(activity: Activity): boolean {
  return independentReviewActivities.includes(activity);
}

export const independentReviewInstructions: readonly string[] = [
  '独立审查（每个 Spec 必须）：实现与运行验证完成后，为整个 Spec 派发一次独立审查子智能体，覆盖需求符合性、代码质量和适用的接口兼容性；实现者自查不能替代，简单模块也不得跳过。',
  '审查按完整 Spec 集中进行，不按单个微任务分别派发；阻塞问题修复后，对相关修改复审。审查者只审查、不代替实现者修改。',
  `把 Reviewer（含 independent-subagent 角色及标识）、Reviewed Version、Scope、Dispatch（真实宿主调用/记录引用）、Result: PASS、Blocking Issues: 0、Re-review（修复复审经过或无阻塞修复）写入 check.md 的 ## ${independentReviewSection} 段。`,
  '宿主未提供派发次数时把计数写 unknown；这不替代审查调用的真实记录引用。Core 仅校验审查记录，不能认证宿主确实派发或证明代码正确。不得编造调用或记录。',
];

/** Validate a structured report, not the authenticity of the referenced host record. */
export function independentReviewErrors(markdown: string): string[] {
  const sections = markdownSections(visibleMarkdown(markdown), (title) => title.toLowerCase() === independentReviewSection.toLowerCase());
  if (sections.length !== 1) return ['Expected exactly one ## Independent Review section.'];
  const body = sections[0]!.body;
  const value = (name: string) => {
    const matches = [...body.matchAll(new RegExp(`^[ \\t]*(?:[-*+] +)?${name}:[ \\t]*(.*)$`, 'gmi'))];
    return matches.length === 1 ? matches[0]?.[1]?.trim() ?? '' : '';
  };
  const errors: string[] = [];
  for (const name of independentReviewFields) {
    if (!value(name) || /^(unknown|none|n\/a|pending|<[^>]+>)$/i.test(value(name))) errors.push(`Missing meaningful ${name}.`);
  }
  if (!/^independent-subagent[ \t]+[^\s<>]+/i.test(value('Reviewer'))) errors.push('Reviewer must identify an independent-subagent and its host identity.');
  if (value('Result') !== 'PASS' || value('Blocking Issues') !== '0') errors.push('Independent review must PASS with zero blocking issues.');
  return errors;
}
