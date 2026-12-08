import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { approvalAskRules } from '../../src/agents/approval-permissions.js';
import { requirementPath, sha256 } from '../../src/artifacts/artifact-store.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { createSddService } from '../../src/workflow/service.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-mcp-server-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD MCP confirmation protocol', () => {
  it.each(['accept', 'decline', 'cancel', 'reject', 'unsupported'] as const)('handles host form result %s', async (action) => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const path = requirementPath(root, deliveryId);
    await writeFile(path, '# Requirement');
    const client = new Client({ name: 'sdd-test', version: '1.0.0' }, {
      capabilities: action === 'unsupported' ? {} : { elicitation: { form: {} } },
    });
    let forms = 0;
    if (action !== 'unsupported') {
      client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
        forms++;
        if (params.mode === 'url') throw new Error('Expected a form');
        expect(params.message).toContain(`${deliveryId} — Records`);
        expect(params.message).toContain(path);
        expect(params.message).toContain(sha256('# Requirement').slice(7, 15));
        expect(params.message).toContain('Existing current approval: no');
        expect(params.requestedSchema.properties).toMatchObject({
          decision: { enum: ['approve', 'reject'] }, approvedBy: { default: 'Suggested reviewer' },
        });
        if (action === 'decline' || action === 'cancel') return { action };
        return { action: 'accept', content: { decision: action === 'reject' ? 'reject' : 'approve', approvedBy: 'Form Reviewer' } };
      });
    }

    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({
        name: 'sdd_approve', arguments: { root, deliveryId, artifact: 'requirement', approvedBy: 'Suggested reviewer' },
      });
      const { delivery } = await service.getStatus({ deliveryId });
      expect(forms).toBe(action === 'unsupported' ? 0 : 1);
      if (action === 'accept') {
        expect(result.isError).toBeUndefined();
        expect(delivery.approvals.requirement).toMatchObject({ confirmation: 'elicitation', approvedBy: 'Form Reviewer' });
      } else {
        expect(result).toMatchObject({ isError: true, content: [expect.objectContaining({ text: expect.stringContaining(action === 'unsupported' ? 'APPROVAL_CONFIRMATION_UNAVAILABLE' : 'APPROVAL_DECLINED') })] });
        expect(delivery.approvals).toEqual({});
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it.each([
    { name: 'claude-code', ask: true, bypass: false, sameWorkspace: true, allowed: true },
    { name: 'claude-code', ask: false, bypass: false, sameWorkspace: true, allowed: false },
    { name: 'claude-code', ask: true, bypass: true, sameWorkspace: true, allowed: false },
    { name: 'cursor', ask: true, bypass: false, sameWorkspace: true, allowed: false },
    { name: 'claude-code', ask: true, bypass: false, sameWorkspace: false, allowed: false },
  ])('checks fallback for $name with ask=$ask, bypass=$bypass, sameWorkspace=$sameWorkspace', async ({ name, ask, bypass, sameWorkspace, allowed }) => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement');
    await mkdir(join(root, '.claude'));
    await writeFile(join(root, '.claude/settings.json'), JSON.stringify({ permissions: {
      ask: ask ? approvalAskRules : [], allow: ask ? [] : approvalAskRules,
    } }));
    if (bypass) await writeFile(join(root, '.claude/settings.local.json'), JSON.stringify({
      permissions: { defaultMode: 'bypassPermissions' },
    }));

    const server = createMcpServer(sameWorkspace ? root : await createRoot());
    const client = new Client({ name, version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      for (const [tool, args] of [
        ['sdd_approve', { artifact: 'requirement' }],
        ['sdd_decide_design', { required: true, reason: 'Reviewed' }],
      ] as const) {
        const result = await client.callTool({ name: tool, arguments: { ...args, root, deliveryId, approvedBy: 'Reviewer' } });
        if (allowed) expect(result.isError).toBeUndefined();
        else expect(result).toMatchObject({ isError: true, content: [
          expect.objectContaining({ text: expect.stringContaining('APPROVAL_CONFIRMATION_UNAVAILABLE') }),
        ] });
      }
      const { delivery } = await service.getStatus({ deliveryId });
      if (allowed) {
        expect(delivery.approvals.requirement?.confirmation).toBe('host-permission');
        expect(delivery.design?.confirmation).toBe('host-permission');
      } else {
        expect(delivery.approvals).toEqual({});
        expect(delivery.design).toBeUndefined();
        expect(await service.events({ deliveryId })).toHaveLength(1);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('waits up to ten minutes for the form and reports SDK timeout without writing', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement');
    const server = createMcpServer();
    const elicit = vi.spyOn(server.server, 'elicitInput').mockRejectedValue(new McpError(ErrorCode.RequestTimeout, 'Request timed out'));
    const client = new Client({ name: 'sdd-test', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({
        name: 'sdd_approve', arguments: { root, deliveryId, artifact: 'requirement' },
      });
      expect(elicit).toHaveBeenCalledWith(expect.objectContaining({ mode: 'form' }), expect.objectContaining({ timeout: 600_000 }));
      expect(result).toMatchObject({ isError: true, content: [
        expect.objectContaining({ text: expect.stringContaining('APPROVAL_CONFIRMATION_TIMEOUT') }),
      ] });
      expect(await service.events({ deliveryId })).toHaveLength(1);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('records the human form’s Design decision and reason', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const client = new Client({ name: 'sdd-test', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      if (params.mode === 'url') throw new Error('Expected a form');
      expect(params.requestedSchema.properties).toMatchObject({
        required: { type: 'boolean', default: false }, reason: { default: 'Suggested reason' },
      });
      return { action: 'accept', content: { decision: 'approve', approvedBy: 'Reviewer', required: true, reason: 'Public API change' } };
    });
    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      expect((await client.callTool({
        name: 'sdd_decide_design', arguments: { root, deliveryId, required: false, reason: 'Suggested reason' },
      })).isError).toBeUndefined();
      expect((await service.getStatus({ deliveryId })).delivery.design).toEqual({
        required: true, reason: 'Public API change', approvedBy: 'Reviewer', confirmation: 'elicitation',
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('Team SDD stdio MCP server', () => {
  it('lists Team SDD tools and returns a JSON status result over stdio', async () => {
    const root = await createRoot();

    const client = new Client({ name: 'team-sdd-test-client', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist/mcp-server.js')],
      stderr: 'pipe',
    });

    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map(({ name }) => name)).toEqual(expect.arrayContaining([
        'sdd_list', 'sdd_select_execution', 'sdd_new', 'sdd_spec_create', 'sdd_spec_update', 'sdd_spec_remove', 'sdd_status', 'sdd_next',
        'sdd_verify', 'sdd_inspect', 'sdd_doctor', 'sdd_template', 'sdd_approve', 'sdd_submit_artifact',
        'sdd_get_context', 'sdd_assess_design', 'sdd_decide_design',
      ]));
      const byName = new Map(tools.tools.map((tool) => [tool.name, tool]));
      expect(byName.get('sdd_list')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(byName.get('sdd_doctor')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(byName.get('sdd_select_execution')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
      expect(byName.get('sdd_approve')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
      expect(byName.get('sdd_decide_design')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
      expect(byName.get('sdd_submit_artifact')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });

      const created = await client.callTool({ name: 'sdd_new', arguments: { root, title: 'Records', type: 'APPLICATION_INIT' } });
      expect(created.isError).toBeUndefined();
      expect(created.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"deliveryId":"DLV-001"') })]);
      const blocked = await client.callTool({ name: 'sdd_verify', arguments: { root, deliveryId: 'DLV-001' } });
      expect(blocked.isError).toBe(true);
      expect(blocked.content).toEqual([expect.objectContaining({ text: expect.stringContaining('"activity":"REQUIREMENT"') })]);
      const selected = await client.callTool({ name: 'sdd_select_execution', arguments: { root, deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer' } });
      expect(JSON.stringify(selected)).toContain('true');
      const result = await client.callTool({ name: 'sdd_status', arguments: { root } });
      const content = (result as { content: Array<{ type: string; text?: string }> }).content;
      const text = content.find((item) => item.type === 'text');
      expect(text).toBeDefined();
      expect(JSON.parse(text?.text ?? '{}')).toMatchObject({
        ok: true,
        data: { delivery: { id: 'DLV-001' } },
      });
    } finally {
      await transport.close();
    }
  });
});
