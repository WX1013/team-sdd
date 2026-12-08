import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { buildWorkspaceSnapshot, readDeliveryMarkdownFile, renderUiHtml, startUiServer } from '../src/ui/index.js';
import { LocalDeliveryRepository } from '../src/storage/local-repositories.js';
import { createSddService } from '../src/workflow/service.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sdd-ui-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('UI offline bundle', () => {
  it('renders zero-CDN self-contained HTML with valid JS syntax', () => {
    const html = renderUiHtml();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('审批方式');
    expect(html).toContain("value === 'host-permission' || value === 'cli-non-tty'");
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    for (const id of [
      'overview-kanban',
      'overview-search',
      'view-canvas',
      'view-docs',
      'view-events',
      'inspector-drawer',
      'drawer-footer',
      'btn-drawer-footer-drill',
      'btn-filter-blockers',
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
  });
});

describe('UI read-model', () => {
  it('returns an empty snapshot safely for an uninitialized workspace', async () => {
    const root = await makeTempWorkspace();
    const snapshot = await buildWorkspaceSnapshot(root);

    expect(snapshot.deliveries).toEqual([]);
    expect(snapshot.invalid).toEqual([]);
    expect(snapshot.workspace.rootPath).toBe(root);
  });

  it('aggregates multi-state deliveries, specs, tasks, markdown files, and invalid metadata safely', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });

    // 1. DLV-001: Not started (unapproved REQUIREMENT)
    await service.createDelivery({ id: 'DLV-001', title: '会话超时策略', type: 'FEATURE_CHANGE' });
    await writeFile(
      join(root, 'sdd', 'deliveries', 'DLV-001', 'requirement.md'),
      '# 会话超时需求\n\n## 来源\n安全审计\n\n## 范围\n- 编号：REQ-001\n- 说明：配置超时阈值\n\n## 需求基线\n等待审批。\n',
      'utf8',
    );

    // 2. DLV-002: In progress (approved requirement, skipped design, Spec with plan + check)
    await service.createDelivery({ id: 'DLV-002', title: '灰度通知开关', type: 'FEATURE_CHANGE' });
    await writeFile(
      join(root, 'sdd', 'deliveries', 'DLV-002', 'requirement.md'),
      '# 灰度开关需求\n\n## 来源\n运营需求\n\n## 范围\n- 编号：REQ-101\n- 编号：REQ-102\n\n## 需求基线\n已冻结。\n',
      'utf8',
    );
    await service.approve({ confirmation: 'host-permission', deliveryId: 'DLV-002', artifact: 'requirement', approvedBy: '张产品' });
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-002', required: false, reason: '纯配置开关无需设计', approvedBy: '李架构' });
    await service.submitArtifact({ deliveryId: 'DLV-002', kind: 'requirement' });
    await service.createSpecPack({
      deliveryId: 'DLV-002',
      id: 'SP-001',
      title: '灰度路由实现',
      acceptanceCriteria: ['AC-1', 'AC-2'],
    });
    await writeFile(
      join(root, 'sdd', 'deliveries', 'DLV-002', 'specs', 'SP-001', 'spec.md'),
      '# Spec SP-001\n\n## Goal\n灰度路由\n\n## Requirement Sources\n- REQ-101\n- REQ-102\n\n## Scope\n开关控制\n\n## Out of Scope\n无\n\n## Acceptance Criteria\n- AC-1\n- AC-2\n\n## Dependencies\nNone\n\n## Constraints\n独立审查\n\n## Expected Impact\n`src/router.ts`\n',
      'utf8',
    );
    await writeFile(
      join(root, 'sdd', 'deliveries', 'DLV-002', 'specs', 'SP-001', 'plan.md'),
      '# Plan SP-001\n\n- [x] Task 1: 路由判定 `src/router.ts`\n- [ ] Task 2: 回滚单测 `tests/router.test.ts`\n',
      'utf8',
    );
    await writeFile(
      join(root, 'sdd', 'deliveries', 'DLV-002', 'specs', 'SP-001', 'check.md'),
      '# Check SP-001\n\n- Tests: PASS\n- Build: PASS\n- Static Checks: PASS\n- Reviewer: rev-agent\n- Blocking Issues: 0\n',
      'utf8',
    );

    // 3. Corrupted delivery directory should land in `invalid` without breaking snapshot
    const brokenDir = join(root, 'sdd', 'deliveries', 'DLV-999');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, 'delivery.yaml'), 'not: [valid: yaml', 'utf8');

    const snapshot = await buildWorkspaceSnapshot(root);
    expect(snapshot.workspace.checksPreset).toBe('node');
    expect(snapshot.deliveries.map((d) => d.id)).toEqual(['DLV-001', 'DLV-002']);
    expect(snapshot.invalid.some((x) => x.id === 'DLV-999')).toBe(true);

    const d1 = snapshot.deliveries.find((d) => d.id === 'DLV-001')!;
    expect(d1.simpleStatus.key).toBe('not_started');
    expect(d1.requirement.reqs).toEqual(['REQ-001']);
    expect(d1.requirement.blockers.length).toBeGreaterThan(0);

    const d2 = snapshot.deliveries.find((d) => d.id === 'DLV-002')!;
    expect(d2.simpleStatus.key).toBe('in_progress');
    expect(d2.requirement.approval?.valid).toBe(true);
    expect(d2.requirement.approval).toMatchObject({ by: '张产品', confirmation: 'host-permission' });
    expect(d2.designDecision).toMatchObject({ by: '李架构', confirmation: 'cli-tty' });
    expect(d2.events).toContainEqual(expect.objectContaining({
      type: 'requirement.approved', detail: expect.stringContaining('host-permission'), tone: 'warning',
    }));
    expect(d2.design.status).toBe('skipped');
    expect(d2.specs).toHaveLength(1);
    expect(d2.specs[0]!.reqs).toEqual(['REQ-101', 'REQ-102']);
    expect(d2.specs[0]!.plan.tasks).toHaveLength(2);
    expect(d2.specs[0]!.plan.tasks[0]!.state).toBe('done');
    expect(d2.specs[0]!.plan.changedFiles).toBe(2);
    expect(d2.specs[0]!.check.tests).toBe('pass');
    expect(d2.markdownFiles.map((f) => f.path)).toContain('sdd/deliveries/DLV-002/specs/SP-001/plan.md');
    expect(d2.events.length).toBeGreaterThan(0);
  });

  it('exposes one group approval for multiple Spec documents', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const path = join(root, 'sdd/deliveries', deliveryId);
    const repository = new LocalDeliveryRepository(root);
    const delivery = await repository.read(deliveryId);
    await repository.save({ ...delivery, state: 'SPEC' });
    for (const id of ['SP-001', 'SP-002']) await service.createSpecPack({ deliveryId, id, title: id });
    await service.approve({ deliveryId, artifact: 'spec', approvedBy: 'Reviewer', confirmation: 'cli-tty' });

    const current = (await buildWorkspaceSnapshot(root)).deliveries[0]!;
    expect(current.specApproval).toMatchObject({ by: 'Reviewer', confirmation: 'cli-tty', valid: true });
    const specs = current.markdownFiles.filter((file) => file.name === 'spec.md');
    expect(specs.map((file) => file.approval)).toEqual([null, null]);

    await writeFile(join(path, 'specs/SP-002/spec.md'), '# Changed');
    const stale = (await buildWorkspaceSnapshot(root)).deliveries[0]!;
    expect(stale.specApproval?.valid).toBe(false);
  });

  it('reads delivery markdown safely and rejects traversal, non-md, cross-delivery, and symlink paths', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });
    await service.createDelivery({ id: 'DLV-001', title: '测试交付', type: 'FEATURE_CHANGE' });
    const reqFile = join(root, 'sdd', 'deliveries', 'DLV-001', 'requirement.md');
    await writeFile(reqFile, '# 需求文档\n\n正文内容', 'utf8');

    const ok = await readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-001/requirement.md');
    expect(ok.exists).toBe(true);
    expect(ok.content).toContain('# 需求文档');

    const missing = await readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-001/design.md');
    expect(missing.exists).toBe(false);
    expect(missing.content).toBe('');

    await expect(readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-001/delivery.yaml')).rejects.toThrow(/PROJECT_PATH_UNSAFE|must stay inside/i);
    await expect(readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-001/../../../etc/passwd.md')).rejects.toThrow();
    await expect(readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-002/requirement.md')).rejects.toThrow();

    const outsideFile = join(tmpdir(), `sdd-outside-${Date.now()}.md`);
    await writeFile(outsideFile, '# Secret', 'utf8');
    const linkPath = join(root, 'sdd', 'deliveries', 'DLV-001', 'evil.md');
    await symlink(outsideFile, linkPath);
    try {
      await expect(readDeliveryMarkdownFile(root, 'DLV-001', 'sdd/deliveries/DLV-001/evil.md')).rejects.toThrow();
    } finally {
      await rm(outsideFile, { force: true });
    }
  });
});

describe('UI local HTTP & SSE server', () => {
  it('serves read-only endpoints, rejects mutations, and broadcasts SSE updates', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });
    await service.createDelivery({ id: 'DLV-001', title: '可视化测试', type: 'FEATURE_CHANGE' });
    await writeFile(join(root, 'sdd', 'deliveries', 'DLV-001', 'requirement.md'), '# 需求测试\n', 'utf8');

    const handle = await startUiServer({ root, port: 0 });
    try {
      expect(handle.host).toBe('127.0.0.1');
      expect(handle.port).toBeGreaterThan(0);

      // 1. HTML entry with security headers
      const htmlRes = await fetch(handle.url);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(htmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await htmlRes.text()).toContain('Team SDD');

      // 2. Snapshot JSON
      const snapRes = await fetch(`${handle.url}/api/snapshot`);
      expect(snapRes.status).toBe(200);
      const snap = await snapRes.json() as { deliveries: Array<{ id: string }> };
      expect(snap.deliveries.map((d) => d.id)).toEqual(['DLV-001']);

      // 3. Markdown endpoint + path traversal protection
      const mdRes = await fetch(`${handle.url}/api/deliveries/DLV-001/markdown?path=${encodeURIComponent('sdd/deliveries/DLV-001/requirement.md')}`);
      expect(mdRes.status).toBe(200);
      const mdJson = await mdRes.json() as { exists: boolean; content: string };
      expect(mdJson.exists).toBe(true);
      expect(mdJson.content).toContain('# 需求测试');

      const badMdRes = await fetch(`${handle.url}/api/deliveries/DLV-001/markdown?path=${encodeURIComponent('sdd/deliveries/DLV-001/delivery.yaml')}`);
      expect(badMdRes.status).toBe(400);

      // 4. Strictly read-only: reject POST & DELETE
      const postRes = await fetch(`${handle.url}/api/snapshot`, { method: 'POST' });
      expect(postRes.status).toBe(405);
      expect(postRes.headers.get('allow')).toBe('GET, HEAD');

      const delRes = await fetch(`${handle.url}/api/snapshot`, { method: 'DELETE' });
      expect(delRes.status).toBe(405);

      // 5. SSE stream emits connected + update
      const abort = new AbortController();
      const sseRes = await fetch(`${handle.url}/api/events`, { signal: abort.signal });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let received = '';

      const firstChunk = await reader.read();
      received += decoder.decode(firstChunk.value, { stream: true });
      expect(received).toContain('event: connected');

      handle.notifyChange('test-trigger');
      const secondChunk = await reader.read();
      received += decoder.decode(secondChunk.value, { stream: true });
      expect(received).toContain('event: update');
      expect(received).toContain('test-trigger');

      abort.abort();
    } finally {
      await handle.close();
    }
  });
});

describe('CLI sdd ui command', () => {
  it('starts on loopback, respects --no-open, and rejects invalid ports', async () => {
    const root = await makeTempWorkspace();
    const openedUrls: string[] = [];

    const noOpenResult = await runCli(['ui', '--port', '0', '--no-open'], root, {
      openBrowser: (url) => openedUrls.push(url),
      waitForUiShutdown: async (handle) => {
        const res = await fetch(`${handle.url}/api/snapshot`);
        expect(res.status).toBe(200);
      },
    });
    expect(noOpenResult.exitCode).toBe(0);
    expect(noOpenResult.stdout).toContain('http://127.0.0.1:');
    expect(openedUrls).toEqual([]);

    const openResult = await runCli(['ui', '--port', '0'], root, {
      openBrowser: (url) => openedUrls.push(url),
      waitForUiShutdown: async () => {},
    });
    expect(openResult.exitCode).toBe(0);
    expect(openedUrls).toHaveLength(1);
    expect(openedUrls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const invalidPortResult = await runCli(['ui', '--port', '99999', '--no-open'], root);
    expect(invalidPortResult.exitCode).toBe(1);
    expect(invalidPortResult.stderr).toContain('Invalid port');
  });
});
