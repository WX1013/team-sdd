import type { ArtifactKind } from '../artifacts/artifact-store.js';
import { defaultProjectConfig, resolveProjectCheckCommands, type ProjectChecks } from '../config/project-config.js';
import type { DeliveryMetadata, SpecSummary } from '../domain/types.js';
import { independentReviewSection } from '../runtime/review-policy.js';
import { requirementSkill } from './requirement.js';
import { specSplitSkill } from './spec-split.js';
import { technicalDesignSkill } from './technical-design.js';

export type ArtifactTemplateInput = {
  kind: ArtifactKind;
  delivery: Pick<DeliveryMetadata, 'id' | 'title'> & Partial<Pick<DeliveryMetadata, 'specs'>>;
  spec?: SpecSummary;
  specMarkdown?: string;
  checks?: ProjectChecks;
};

const templatePlaceholderRegex = /\[\[SDD_TEMPLATE:[^\]]+\]\]|<(?:核验完成后|运行 |审查后填写|真实审查者|所审查的|本 Spec 的|真实宿主|审查完成后|阻塞问题数|修复后的|最后一次|ISO-8601|运行完成后|说明本 Spec|说明接口或|仅当 AC|测试命令|构建命令|静态检查命令)[^>\n]*>/;

export function findUnfilledTemplatePlaceholder(markdown: string): string | undefined {
  return markdown.match(templatePlaceholderRegex)?.[0];
}

function extractAcceptanceCriteriaFromMarkdown(markdown: string | undefined): string[] {
  if (!markdown) return [];
  const headings = [...markdown.matchAll(/^##\s+(.+)$/gm)];
  const index = headings.findIndex((match) => match[1]?.trim() === 'Acceptance Criteria');
  if (index < 0) return [];
  const current = headings[index]!;
  const start = (current.index ?? 0) + current[0].length;
  const end = headings[index + 1]?.index ?? markdown.length;
  return [...new Set(markdown.slice(start, end).match(/\bAC-\d+\b/g) ?? [])];
}

function resolveTemplateCriteria(spec: SpecSummary, specMarkdown?: string): string[] {
  const fromBody = extractAcceptanceCriteriaFromMarkdown(specMarkdown);
  if (fromBody.length > 0) return fromBody;
  if (spec.acceptanceCriteria.length > 0) return [...spec.acceptanceCriteria];
  return ['AC-1'];
}

function formatCheckCommands(checks: ProjectChecks = defaultProjectConfig.checks) {
  const commands = resolveProjectCheckCommands(checks);
  return {
    test: commands.test.join(' '),
    typecheck: commands.typecheck.join(' '),
    build: commands.build.join(' '),
  };
}

export function renderPlanTemplate(input: {
  delivery: Pick<DeliveryMetadata, 'id' | 'title'>;
  spec: SpecSummary;
  specMarkdown?: string;
  checks?: ProjectChecks;
}): string {
  const { delivery, spec } = input;
  const criteria = resolveTemplateCriteria(spec, input.specMarkdown);
  const commands = formatCheckCommands(input.checks);
  const checkSummary = `${commands.test}、${commands.typecheck}、${commands.build}`;
  const tasks = criteria
    .map((criterion, index) => [
      `### Task ${index + 1}: 实现并验证 ${criterion}`,
      '',
      `Covers ${criterion}`,
      '',
      '#### Test',
      '',
      `- [[SDD_TEMPLATE: 编写覆盖 ${criterion} 的失败测试（RED），说明正常路径与边界条件]]`,
      '',
      '#### Implementation',
      '',
      `- [[SDD_TEMPLATE: 说明满足 ${criterion} 所需的最小模块、接口或数据变更，不预写完整源码]]`,
      '',
      '#### Verification',
      '',
      `- [[SDD_TEMPLATE: 列出针对 ${criterion} 的聚焦测试与项目固定检查（${checkSummary}）验证方式]]`,
    ].join('\n'))
    .join('\n\n');

  return [
    '# Plan',
    '',
    `Delivery: ${delivery.id} · ${delivery.title}`,
    `Spec Pack: ${spec.id} · ${spec.title}`,
    '',
    tasks,
    '',
  ].join('\n');
}

export function renderSpecCheckTemplate(input: {
  delivery: Pick<DeliveryMetadata, 'id' | 'title'>;
  spec: SpecSummary;
  specMarkdown?: string;
  checks?: ProjectChecks;
}): string {
  const { delivery, spec } = input;
  const criteria = resolveTemplateCriteria(spec, input.specMarkdown);
  const commands = formatCheckCommands(input.checks);
  const acLines = criteria
    .map((criterion) => `- ${criterion} <核验完成后替换为真实结果并附观测证据>`)
    .join('\n');

  return [
    '# Check',
    '',
    `Delivery: ${delivery.id} · ${delivery.title}`,
    `Spec Pack: ${spec.id} · ${spec.title}`,
    '',
    '## Automated Verification',
    '',
    `- Tests <运行 ${commands.test} 后替换为真实结果>`,
    `- Build <运行 ${commands.build} 后替换为真实结果>`,
    `- Static Checks <运行 ${commands.typecheck} 后替换为真实结果>`,
    '',
    '## Acceptance Criteria',
    '',
    acLines,
    '',
    '## Code Review',
    '',
    'Critical Issues: <审查后填写真实数量>',
    'Important Issues: <审查后填写真实数量>',
    '',
    `## ${independentReviewSection}`,
    '',
    'Reviewer: independent-subagent <真实审查者标识>',
    'Reviewed Version: <所审查的提交、工作树快照或其他可定位版本>',
    'Scope: <本 Spec 的实现、需求和兼容性审查范围>',
    'Dispatch: <真实宿主调用标识或可查询记录引用>',
    'Result: <审查完成后填写真实结论>',
    'Blocking Issues: <阻塞问题数>',
    'Re-review: <修复后的复审经过，或说明无阻塞修复>',
    '',
    '## Fresh Verification Evidence',
    '',
    '- Command: <最后一次实际执行的验证命令>',
    '- Occurred At: <ISO-8601 执行时间>',
    '- Result: <运行完成后填写真实结论>',
    '',
    '## Integration & Compatibility Boundary',
    '',
    '- 本方完成：<说明本 Spec 范围内已验证的实现>',
    '- 契约兼容证据：<说明接口或数据契约兼容性证据，不适用则写明原因>',
    '- 对端真实联调：<仅当 AC 明确要求时必须完成；否则记录范围外或未验证，不用 Mock 冒充联调>',
    '',
  ].join('\n');
}

export function renderDeliveryCheckTemplate(input: {
  delivery: Pick<DeliveryMetadata, 'id' | 'title'> & Partial<Pick<DeliveryMetadata, 'specs'>>;
}): string {
  const { delivery } = input;
  const specs = delivery.specs ?? [];
  const reviewSummary = specs.length === 0
    ? '- <汇总各 Spec Pack 的独立审查结果>'
    : specs.map((spec) => `- ${spec.id} (${spec.title}): <引用已通过的 specs/${spec.id}/check.md 独立审查记录>`).join('\n');

  return [
    '# Delivery Check',
    '',
    `Delivery: ${delivery.id} · ${delivery.title}`,
    '',
    '## Requirement Coverage',
    '',
    'Requirement Coverage: <核验全部已批准需求编号均已覆盖后填写覆盖率>',
    '',
    '## Independent Review Summary',
    '',
    reviewSummary,
    '',
    '## Integration Verification',
    '',
    '- Integration: <运行跨 Spec 集成验证后记录真实结果与证据>',
    '- 本方完成 / 契约兼容 / 对端真实联调：<分别记录，不以 Mock 冒充真实联调>',
    '',
    '## Regression Verification',
    '',
    '- Regression: <运行回归测试并记录真实命令、时间与结果>',
    '',
    '## Delivery Level Acceptance',
    '',
    '- Delivery Level Acceptance: <核对整体交付验收项并记录真实结果>',
    '',
  ].join('\n');
}

export function renderArtifactTemplate(input: ArtifactTemplateInput): string {
  switch (input.kind) {
    case 'requirement':
      return requirementSkill.renderTemplate({ delivery: input.delivery as DeliveryMetadata });
    case 'design':
      return technicalDesignSkill.renderTemplate({ delivery: input.delivery as DeliveryMetadata });
    case 'spec':
      if (!input.spec) throw new Error('Spec template requires a Spec Pack');
      return specSplitSkill.renderTemplate({ delivery: input.delivery as DeliveryMetadata, spec: input.spec });
    case 'plan':
      if (!input.spec) throw new Error('Plan template requires a Spec Pack');
      return renderPlanTemplate({
        delivery: input.delivery,
        spec: input.spec,
        specMarkdown: input.specMarkdown,
        checks: input.checks,
      });
    case 'check':
      return input.spec
        ? renderSpecCheckTemplate({
            delivery: input.delivery,
            spec: input.spec,
            specMarkdown: input.specMarkdown,
            checks: input.checks,
          })
        : renderDeliveryCheckTemplate({ delivery: input.delivery });
  }
}
