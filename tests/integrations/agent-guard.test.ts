import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli.js';
import { evaluateAgentHookPayload, isGovernedStatePath, claudePreToolUseHookCommand } from '../../src/integrations/agent-guard.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-agent-guard-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Agent runtime write guard', () => {
  it('blocks direct writes to .sdd and delivery.yaml while allowing canonical artifacts and source files', async () => {
    const root = await createRoot();

    expect(isGovernedStatePath(root, '.sdd/config.yaml')).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, join(root, '.sdd', 'events', 'DLV-001.jsonl'))).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, '.sdd/runtime/agent-installations.json')).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/delivery.yaml')).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, join(root, 'sdd', 'deliveries', 'DLV-001', 'specs', '..', 'delivery.yaml'))).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/.execution-selection.lock')).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/.workflow-mutation.lock')).toMatchObject({ blocked: true });

    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/requirement.md')).toMatchObject({ blocked: false });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/design.md')).toMatchObject({ blocked: false });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/specs/SP-001/spec.md')).toMatchObject({ blocked: false });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/specs/SP-001/plan.md')).toMatchObject({ blocked: false });
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/specs/SP-001/check.md')).toMatchObject({ blocked: false });
    expect(isGovernedStatePath(root, 'src/app.ts')).toMatchObject({ blocked: false });
  });

  it('blocks the pending mutation directory and its descendants in the guard hook', async () => {
    const root = await createRoot();
    const staging = 'sdd/deliveries/DLV-001/.workflow-mutation.pending-abc123';
    expect(isGovernedStatePath(root, staging).blocked).toBe(true);
    const blocked = await runCli(['guard-hook', '--path', staging + '/.workflow-mutation.lock/owner.json'], root);
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');
    expect(isGovernedStatePath(root, 'sdd/deliveries/DLV-001/specs/SP-001/.workflow-mutation.pending-notes.md').blocked).toBe(false);
  });

  it('recognizes governed paths in a nested project and a separate worktree', async () => {
    const root = await createRoot();
    const nested = join(root, 'apps', 'api');
    const sibling = await createRoot();
    for (const project of [nested, sibling]) {
      await mkdir(join(project, '.sdd'), { recursive: true });
      expect(isGovernedStatePath(root, join(project, 'sdd/deliveries/DLV-001/delivery.yaml')).blocked).toBe(true);
      expect(isGovernedStatePath(root, join(project, 'sdd/deliveries/DLV-001/requirement.md')).blocked).toBe(false);
    }
    if (process.platform === 'darwin' || process.platform === 'win32') {
      expect(isGovernedStatePath(root, join(root.toUpperCase(), '.SDD/config.yaml')).blocked).toBe(true);
    }
  });

  it('evaluates Claude Code PreToolUse payloads for Write, Edit, and MultiEdit', async () => {
    const root = await createRoot();

    expect(evaluateAgentHookPayload({
      root,
      payload: {
        tool_name: 'Write',
        tool_input: { file_path: join(root, 'sdd/deliveries/DLV-001/delivery.yaml') },
      },
    })).toMatchObject({
      allowed: false,
      code: 'GOVERNED_STATE_WRITE_BLOCKED',
    });

    expect(evaluateAgentHookPayload({
      root,
      payload: {
        tool_name: 'MultiEdit',
        tool_input: {
          edits: [
            { file_path: 'src/index.ts' },
            { file_path: '.sdd/events/DLV-001.jsonl' },
          ],
        },
      },
    })).toMatchObject({
      allowed: false,
      code: 'GOVERNED_STATE_WRITE_BLOCKED',
    });

    expect(evaluateAgentHookPayload({
      root,
      payload: {
        tool_name: 'Edit',
        tool_input: { file_path: 'sdd/deliveries/DLV-001/requirement.md' },
      },
    })).toMatchObject({ allowed: true });
  });

  it('exits with code 2 from sdd guard-hook when blocking a governed path and 0 when allowed', async () => {
    const root = await createRoot();

    const blocked = await runCli(['guard-hook', '--path', 'sdd/deliveries/DLV-001/delivery.yaml'], root);
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');

    const blockedPayload = await runCli(
      ['guard-hook', '--payload', JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '.sdd/config.yaml' } })],
      root,
    );
    expect(blockedPayload.exitCode).toBe(2);
    expect(blockedPayload.stderr).toContain('GOVERNED_STATE_WRITE_BLOCKED');

    const allowed = await runCli(['guard-hook', '--path', 'sdd/deliveries/DLV-001/plan.md'], root);
    expect(allowed.exitCode).toBe(0);
  });

  it('still blocks writes to repository governed state when invoked from a nested subdirectory', async () => {
    const repoRoot = await createRoot();
    const nestedDir = join(repoRoot, 'packages', 'web');
    await mkdir(join(repoRoot, '.sdd'), { recursive: true });
    await mkdir(nestedDir, { recursive: true });

    expect(isGovernedStatePath(nestedDir, '../../.sdd/config.yaml')).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(nestedDir, join(repoRoot, 'sdd/deliveries/DLV-001/delivery.yaml'))).toMatchObject({ blocked: true });
    expect(isGovernedStatePath(nestedDir, join(repoRoot, 'sdd/deliveries/DLV-001/requirement.md'))).toMatchObject({ blocked: false });
    expect(claudePreToolUseHookCommand).toContain('process.env.CLAUDE_PROJECT_DIR');
  });
});
