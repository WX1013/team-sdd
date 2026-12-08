import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { requirementPath } from '../../src/artifacts/artifact-store.js';
import { createToolHandlers } from '../../src/mcp/tools.js';
import { createSddService } from '../../src/workflow/service.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-mcp-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD MCP Tool adapters', () => {
  it.each(['confirmed', 'declined', 'cancelled', 'unsupported', 'host-permission'] as const)('handles %s approval confirmation', async (status) => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement');
    const tools = createToolHandlers({ confirm: async () => status === 'confirmed'
      ? { status, confirmation: 'elicitation', approvedBy: 'Actual reviewer' }
      : { status } });

    const result = await tools.sdd_approve({ root, deliveryId, artifact: 'requirement', approvedBy: 'Suggested reviewer' });
    if (status === 'declined' || status === 'cancelled' || status === 'unsupported') {
      expect(result).toMatchObject({ ok: false, error: { code: status === 'unsupported' ? 'APPROVAL_CONFIRMATION_UNAVAILABLE' : 'APPROVAL_DECLINED' } });
      expect(await service.events({ deliveryId })).toHaveLength(1);
    } else {
      const expected = status === 'confirmed'
        ? { confirmation: 'elicitation', approvedBy: 'Actual reviewer' }
        : { confirmation: 'host-permission', approvedBy: 'Suggested reviewer' };
      expect(result).toMatchObject({ ok: true, data: expected });
      expect((await service.getStatus({ deliveryId })).delivery.approvals.requirement).toMatchObject(expected);
    }
  });

  it('refuses approval if the file changes during confirmation', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const path = requirementPath(root, deliveryId);
    await writeFile(path, '# First');
    const tools = createToolHandlers({ confirm: async () => {
      await writeFile(path, '# Replaced');
      return { status: 'confirmed', confirmation: 'elicitation', approvedBy: 'Reviewer' };
    } });
    await expect(tools.sdd_approve({ root, deliveryId, artifact: 'requirement' })).resolves.toMatchObject({
      ok: false, error: { code: 'APPROVAL_HASH_CHANGED' },
    });
    expect(await service.events({ deliveryId })).toHaveLength(1);
  });

  it('uses the same optional Delivery lookup for status, next and context', async () => {
    const root = await createRoot();
    const tools = createToolHandlers();
    await expect(tools.sdd_next({ root })).resolves.toMatchObject({ ok: false, error: { code: 'NO_ACTIVE_DELIVERY' } });
    await expect(tools.sdd_new({ root, title: 'Records', type: 'APPLICATION_INIT' })).resolves.toMatchObject({ ok: true, data: { deliveryId: 'DLV-001' } });
    await expect(tools.sdd_status({ root })).resolves.toMatchObject({ ok: true, data: { delivery: { id: 'DLV-001' } } });
    await expect(tools.sdd_next({ root })).resolves.toMatchObject({ ok: true, data: { deliveryId: 'DLV-001' } });
    await expect(tools.sdd_get_context({ root })).resolves.toMatchObject({ ok: true, data: { deliveryId: 'DLV-001' } });
    await expect(tools.sdd_approve({ root, artifact: 'requirement', approvedBy: 'Reviewer' })).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_TOOL_INPUT' } });
  });

  it('returns a successful status envelope from an explicit repository root', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });

    await expect(createToolHandlers().sdd_status({ root, deliveryId: 'DLV-001' })).resolves.toMatchObject({
      ok: true,
      data: { delivery: { id: 'DLV-001' } },
    });
  });

  it('returns Gate blockers as a normal Artifact submission result', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });

    await expect(createToolHandlers().sdd_submit_artifact({ root, deliveryId: 'DLV-001', kind: 'requirement' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_ARTIFACT_MISSING' })]),
    });
  });

  it('returns the same resolved Skill runtime from next without executing an Agent', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });

    const tools = createToolHandlers();
    await expect(tools.sdd_next({ root, deliveryId: 'DLV-001' })).resolves.toMatchObject({
      ok: true,
      data: { skillRuntime: { provider: 'team-sdd', skills: ['requirement'], adapter: 'mcp' } },
    });
    await expect(tools.sdd_next({ root, deliveryId: 'DLV-001', capabilities: { mcp: false } })).resolves.toMatchObject({
      ok: true,
      data: { skillRuntime: { adapter: 'prompt' } },
    });
  });

  it('exposes a non-mutating Design assessment separately from a human decision', async () => {
    const root = await createRoot();
    await createSddService({ root }).createDelivery({ id: 'DLV-001', title: 'Records API', type: 'FEATURE_CHANGE' });

    await expect(createToolHandlers().sdd_assess_design({
      root, deliveryId: 'DLV-001', impacts: ['public_api_change'], reason: 'Adds endpoint',
    })).resolves.toMatchObject({ ok: true, data: { recommendation: 'RECOMMENDED' } });
  });

  it('normalizes invalid roots as structured input errors', async () => {
    await expect(createToolHandlers().sdd_status({ root: 'relative', deliveryId: 'DLV-001' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_TOOL_INPUT' },
    });
  });

  it('lists Deliveries, creates Spec Packs, inspects approvals, diagnoses, and renders templates via MCP', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'FEATURE_CHANGE' });
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-001', required: false, reason: 'Small change', approvedBy: 'reviewer' });
    const reqPath = requirementPath(root, 'DLV-001');
    await mkdir(join(reqPath, '..'), { recursive: true });
    await writeFile(reqPath, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });

    const tools = createToolHandlers();
    await expect(tools.sdd_list({ root })).resolves.toMatchObject({
      ok: true,
      data: { deliveries: [expect.objectContaining({ id: 'DLV-001', state: 'REQUIREMENT' })] },
    });
    await expect(tools.sdd_inspect({ root, deliveryId: 'DLV-001' })).resolves.toMatchObject({
      ok: true,
      data: { approvalsCurrent: { requirement: true, design: false, spec: false } },
    });

    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
    await expect(tools.sdd_spec_create({
      root,
      deliveryId: 'DLV-001',
      id: 'SP-001',
      title: 'Records CRUD',
      acceptanceCriteria: ['AC-001'],
    })).resolves.toMatchObject({ ok: true, data: { ok: true } });

    await expect(tools.sdd_template({ root, deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' })).resolves.toMatchObject({
      ok: true,
      data: { kind: 'plan', specId: 'SP-001', template: expect.stringContaining('#### Verification') },
    });
    await expect(tools.sdd_template({ root, deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001' })).resolves.toMatchObject({
      ok: true,
      data: { kind: 'check', specId: 'SP-001', template: expect.stringContaining('## Independent Review') },
    });
    await expect(tools.sdd_template({ root, deliveryId: 'DLV-001', kind: 'check' })).resolves.toMatchObject({
      ok: true,
      data: { kind: 'check', template: expect.stringContaining('# Delivery Check') },
    });
    await expect(tools.sdd_template({ root, deliveryId: 'DLV-001', kind: 'spec' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'SPEC_ID_REQUIRED' },
    });

    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), 'version: 1\nexecution:\n  method: native\n  delegation: auto\nchecks:\n  test: [sh, -c, bad]\n  typecheck: [npm, run, typecheck]\n  build: [npm, run, build]\n');
    await expect(tools.sdd_template({ root, deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' })).resolves.toMatchObject({
      ok: false,
      error: { code: 'INVALID_PROJECT_CONFIG' },
    });

    const doctor = await tools.sdd_doctor({ root });
    expect(doctor.ok).toBe(false);
    expect(doctor.findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PROJECT_CONFIG_INVALID' })]));
  });
});
