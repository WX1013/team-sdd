import { describe, expect, it } from 'vitest';
import { checkPresets } from '../../src/config/project-config.js';
import { getSkillDefinition, renderArtifactTemplate } from '../../src/skills/registry.js';
import type { DeliveryMetadata, SpecSummary } from '../../src/domain/types.js';

const delivery: DeliveryMetadata = {
  id: 'DLV-001',
  title: 'Student records',
  type: 'APPLICATION_INIT',
  state: 'REQUIREMENT',
  approvals: {},
  specs: [],
};

const spec: SpecSummary = {
  id: 'SP-001',
  title: 'Records',
  state: 'READY',
  dependencies: [],
  acceptanceCriteria: ['AC-001'],
};

describe('Team SDD logical Skill Registry', () => {
  it('renders a Chinese Requirement template that defers to PRD identifiers', () => {
    const definition = getSkillDefinition('requirement-analysis');
    const template = definition?.renderTemplate({ delivery });

    expect(template).toContain('## 来源');
    expect(template).toContain('## 需求理解');
    expect(template).toContain('## 范围');
    expect(template).toContain('## 业务规则');
    expect(template).toContain('## 问题');
    expect(template).toContain('## 答复');
    expect(template).toContain('## 需求基线');
    expect(template).toContain('编号：');
    expect(template).not.toContain('REQ-001');
    expect(template).not.toContain('BR-001');
    expect(template).not.toMatch(/\b(TBD|TODO)\b/i);
  });

  it('renders Spec context and an exact Spec submission command', () => {
    const definition = getSkillDefinition('spec-split');
    const template = definition?.renderTemplate({ delivery, spec });

    expect(template).toContain('SP-001 · Records');
    expect(template).toContain('编号：');
    expect(template).not.toContain('REQ-001');
    expect(definition?.submissionCommand({ deliveryId: 'DLV-001', specId: 'SP-001' })).toBe('sdd submit DLV-001 spec --spec SP-001');
  });

  it('renders a Design Requirement Coverage section', () => {
    const template = getSkillDefinition('technical-design')?.renderTemplate({ delivery });
    expect(template).toContain('## Requirement Coverage');
    expect(template).toContain('编号：');
    expect(template).not.toContain('REQ-001');
  });

  it('renders a Plan template covering Spec acceptance criteria and required Task subsections', () => {
    const template = renderArtifactTemplate({ kind: 'plan', delivery, spec });

    expect(template).toContain('SP-001 · Records');
    expect(template).toContain('### Task 1:');
    expect(template).toContain('AC-001');
    expect(template).toContain('#### Test');
    expect(template).toContain('#### Implementation');
    expect(template).toContain('#### Verification');
    expect(template).not.toMatch(/\b(TBD|TODO)\b/i);
  });

  it('renders a Spec Check template with Independent Review fields without pre-filling PASS', () => {
    const template = renderArtifactTemplate({ kind: 'check', delivery, spec });

    expect(template).toContain('## Automated Verification');
    expect(template).toContain('## Acceptance Criteria');
    expect(template).toContain('AC-001');
    expect(template).toContain('## Code Review');
    expect(template).toContain('## Independent Review');
    expect(template).toContain('Reviewer: independent-subagent');
    expect(template).toContain('Reviewed Version:');
    expect(template).toContain('Dispatch:');
    expect(template).toContain('Re-review:');
    expect(template).toContain('## Fresh Verification Evidence');
    expect(template).not.toContain('Tests PASS');
    expect(template).not.toContain('Result: PASS');
    expect(template).not.toMatch(/\b(TBD|TODO)\b/i);
  });

  it('renders a Delivery Check template when no Spec Pack is supplied', () => {
    const template = renderArtifactTemplate({ kind: 'check', delivery: { ...delivery, specs: [spec] } });

    expect(template).toContain('# Delivery Check');
    expect(template).toContain('## Requirement Coverage');
    expect(template).toContain('## Independent Review Summary');
    expect(template).toContain('specs/SP-001/check.md');
    expect(template).toContain('## Integration Verification');
    expect(template).toContain('## Regression Verification');
    expect(template).toContain('## Delivery Level Acceptance');
    expect(template).not.toContain('Requirement Coverage: 100%');
    expect(template).not.toMatch(/\b(TBD|TODO)\b/i);
  });

  it('uses configured non-Node check preset commands and Spec markdown AC identifiers in Plan and Check templates', () => {
    const specMarkdown = '# Spec\n\n## Acceptance Criteria\n\n- AC-010: Export CSV\n- AC-011: Filter permissions\n';
    const staleSpec: SpecSummary = { ...spec, acceptanceCriteria: ['AC-001'] };

    const plan = renderArtifactTemplate({
      kind: 'plan',
      delivery,
      spec: staleSpec,
      specMarkdown,
      checks: checkPresets.go,
    });
    const check = renderArtifactTemplate({
      kind: 'check',
      delivery,
      spec: staleSpec,
      specMarkdown,
      checks: checkPresets.go,
    });

    expect(plan).toContain('AC-010');
    expect(plan).toContain('AC-011');
    expect(plan).not.toContain('AC-001');
    expect(plan).toContain('go test ./...');
    expect(plan).not.toContain('npm test');

    expect(check).toContain('- AC-010 <');
    expect(check).toContain('- AC-011 <');
    expect(check).not.toContain('AC-001');
    expect(check).toContain('- Tests <');
    expect(check).toContain('- Build <');
    expect(check).toContain('- Static Checks <');
    expect(check).toContain('go test ./...');
    expect(check).not.toContain('npm test');
  });
});
