import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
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
        'sdd_list', 'sdd_select_execution', 'sdd_new', 'sdd_spec_create', 'sdd_status', 'sdd_next',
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
