import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as readModel from '../src/ui/read-model.js';
import { LocalEventRepository } from '../src/storage/local-repositories.js';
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
  it('formats Markdown text without rewriting link attributes', () => {
    const script = renderUiHtml().match(/<script>([\s\S]*?)<\/script>/)![1]!;
    const renderer = script.slice(script.indexOf('  var BACKTICK'), script.indexOf('  function renderMarkdownHtml'));
    const escape = script.slice(script.indexOf('  function escapeHtml'), script.indexOf('\n  }', script.indexOf('  function escapeHtml')) + 4);
    const render = new Function(escape + renderer + 'return renderInlineMarkdown;')() as (line: string) => string;
    const rendered = render('[x](#PASS y) [x](javascript:alert(1)) [x](//evil.test) <script> `PASS`');
    expect(rendered).toContain('href="#PASS y"');
    expect(rendered).not.toMatch(/javascript:|\/\/evil\.test|<script>/);
    expect(rendered).toContain('<code class="md-inline-code">PASS</code>');
  });

  it('renders timestamps locally and preserves checkbox counts alongside heading-only Plans', () => {
    const script = renderUiHtml().match(/<script>([\s\S]*?)<\/script>/)![1]!;
    const time = script.slice(script.indexOf('  function formatLocalTime'), script.indexOf('\n  }', script.indexOf('  function formatLocalTime')) + 4);
    const format = new Function(time + 'return formatLocalTime;')() as (value: string) => string;
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Shanghai';
      expect(format('2026-12-08T09:52:00.000Z')).toBe('2026-12-08 17:52 GMT+08:00');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }

    const metricsSource = script.slice(script.indexOf('  function deliveryMetrics'), script.indexOf('  function deliveryStageSummary'));
    const metrics = new Function(metricsSource + 'return deliveryMetrics;')() as (delivery: unknown) => { codeProgress: string };
    expect(metrics({ requirement: {}, design: {}, deliveryCheck: {}, specs: [
      { state: 'CODE', check: {}, plan: { tracksProgress: true, tasks: [{ state: 'done' }, { state: 'active' }] } },
      { state: 'CODE', check: {}, plan: { tracksProgress: false, tasks: [{ state: 'active' }] } },
    ] }).codeProgress).toBe('1/2 · 1 个任务，进行中');
  });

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
    expect(snapshot.configError).toBeUndefined();
    expect(snapshot.workspace.rootPath).toBe(basename(root));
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
      '# Plan SP-001\n\n- [x] unrelated\n\n### Task 1\n- [x] 路由判定 `src/router.ts`\n### Task 2\n- [ ] 回滚单测 `tests/router.test.ts`\n',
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

  it('marks approved Design as stale after changes and describes heading-only Plan progress', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'UI', type: 'APPLICATION_INIT' });
    const directory = join(root, 'sdd/deliveries', deliveryId);
    const repository = new LocalDeliveryRepository(root);
    await repository.save({ ...(await repository.read(deliveryId)), state: 'DESIGN' });
    await writeFile(join(directory, 'design.md'), '# Design');
    await service.approve({ deliveryId, artifact: 'design', approvedBy: 'Reviewer', confirmation: 'cli-tty' });
    await writeFile(join(directory, 'design.md'), '# Changed');
    await repository.save({ ...(await repository.read(deliveryId)), state: 'SPEC' });
    await service.createSpecPack({ deliveryId, id: 'SP-001', title: 'Plan' });
    await writeFile(join(directory, 'specs/SP-001/plan.md'), '# Plan\n\n- [x] Unrelated\n\n### Task 1\n\n### Task 2');
    const delivery = await repository.read(deliveryId);
    await repository.save({ ...delivery, state: 'EXECUTION', specs: [{ ...delivery.specs[0]!, state: 'CODE' }] });
    const view = (await buildWorkspaceSnapshot(root)).deliveries[0]!;
    expect(view.design).toMatchObject({
      statusText: '审批失效，文件在审批后被修改', approval: { valid: false },
    });
    expect(view.specs[0]?.plan.statusText).toBe('2 个任务，进行中');
  });

  it('keeps Deliveries visible under invalid config and marks an active mutation', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });
    const { deliveryId } = await service.createDelivery({ title: 'Visible', type: 'FEATURE_CHANGE' });
    const directory = join(root, 'sdd/deliveries', deliveryId);
    await mkdir(join(directory, '.workflow-mutation.lock'));
    await writeFile(join(root, '.sdd/config.yaml'), 'invalid: [');
    await symlink(join(root, '.sdd/config.yaml'), join(directory, 'design.md'));
    const snapshot = await buildWorkspaceSnapshot(root);
    expect(snapshot.configError?.code).toBe('PROJECT_CONFIG_INVALID');
    expect(snapshot.deliveries[0]).toMatchObject({
      id: deliveryId, updating: true,
      deliveryCheck: { coverage: '未定义需求编号' },
    });
    expect(snapshot.deliveries[0]?.markdownFiles.find((file) => file.name === 'design.md')?.statusText).toBe('路径不安全');
  });

  it('reports unreadable locked Deliveries as updating and keeps diagnostics free of absolute paths', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    await service.init({ checksPreset: 'node' });
    const first = await service.createDelivery({ title: 'Unreadable metadata', type: 'FEATURE_CHANGE' });
    const second = await service.createDelivery({ title: 'Unreadable event log', type: 'FEATURE_CHANGE' });
    const deliveries = join(root, 'sdd/deliveries');
    await mkdir(join(deliveries, first.deliveryId, '.workflow-mutation.lock'));
    await mkdir(join(deliveries, second.deliveryId, '.workflow-mutation.lock'));
    await rm(join(deliveries, first.deliveryId, 'delivery.yaml'));
    await writeFile(join(root, '.sdd/events', second.deliveryId + '.jsonl'), '{');
    const config = join(root, '.sdd/config.yaml');
    await rm(config);
    await symlink(join(root, 'private-config.yaml'), config);
    await symlink(join(root, 'private-delivery'), join(deliveries, 'DLV-999'));

    const snapshot = await buildWorkspaceSnapshot(root);
    expect(snapshot.updating).toEqual([first.deliveryId, second.deliveryId]);
    expect(snapshot.invalid).toEqual([expect.objectContaining({ id: 'DLV-999', code: 'PROJECT_PATH_UNSAFE' })]);
    expect(snapshot.configError).toMatchObject({ code: 'PROJECT_CONFIG_INVALID' });
    expect(JSON.stringify(snapshot)).not.toContain(root);
  });

  it('shows event details in reverse log order when timestamps tie', async () => {
    const root = await makeTempWorkspace();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Events', type: 'FEATURE_CHANGE' });
    const repository = new LocalDeliveryRepository(root);
    await repository.save({ ...(await repository.read(deliveryId)), state: 'SPEC' });
    await service.createSpecPack({ deliveryId, id: 'SP-001', title: 'Runtime' });
    const identity = { deliveryId, occurredAt: '2099-01-15T00:00:00.000Z' };
    await new LocalEventRepository(root).appendMany(deliveryId, [
      { ...identity, type: 'spec.created', metadata: { specId: 'SP-001' } },
      { ...identity, type: 'spec.transitioned', metadata: { specId: 'SP-001', previousState: 'READY', nextState: 'PLAN' } },
      { ...identity, type: 'spec.transitioned', metadata: { specId: 'SP-001', previousState: 'PLAN', nextState: 'CODE' } },
      { ...identity, type: 'check.failed', metadata: { specId: 'SP-001' } },
      { ...identity, type: 'spec.reviewed', metadata: { specId: 'SP-001', hash: 'sha256:1234567890' } },
      { ...identity, type: 'delivery.transitioned', previousState: 'CHECK', nextState: 'DONE' },
      { ...identity, type: 'delivery.completed', metadata: { actor: 'last' } },
    ]);
    const delivery = (await buildWorkspaceSnapshot(root)).deliveries[0]!;
    expect(delivery.events.slice(0, 7).map((event) => event.detail)).toEqual([
      '交付已完成', 'CHECK → DONE', 'SP-001 独立审查通过 · sha256:12345678', 'SP-001 检查未通过',
      'SP-001 PLAN → CODE', 'SP-001 READY → PLAN', '拆分 Spec Pack SP-001 · Runtime',
    ]);
    expect(delivery.updatedBy).toBe('last');
    expect(delivery.updatedAt).toBe(identity.occurredAt);
  });

  it('sizes the Markdown preview buffer to the file', async () => {
    const root = await makeTempWorkspace();
    const { deliveryId } = await createSddService({ root }).createDelivery({ title: 'Preview', type: 'FEATURE_CHANGE' });
    const path = 'sdd/deliveries/' + deliveryId + '/requirement.md';
    const content = '# Small';
    await writeFile(join(root, path), content);
    const alloc = vi.spyOn(Buffer, 'alloc');
    try {
      await expect(readDeliveryMarkdownFile(root, deliveryId, path)).resolves.toMatchObject({ content });
      expect(alloc).toHaveBeenCalledWith(Buffer.byteLength(content) + 1);
      expect(alloc).not.toHaveBeenCalledWith(2 * 1024 * 1024 + 1);
    } finally {
      alloc.mockRestore();
    }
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
  it('validates request authority before exposing any route', async () => {
    const handle = await startUiServer({ root: await makeTempWorkspace(), port: 0 });
    try {
      for (const path of ['/api/snapshot', '/api/deliveries/DLV-001/markdown', '/api/events']) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
          const req = request(handle.url + path, { headers: { Host: 'external.test:' + handle.port } }, (res) => {
            resolve(res.statusCode);
            res.destroy();
          });
          req.on('error', reject);
          req.end();
        });
        expect(status).toBe(421);
      }
      expect((await fetch(handle.url + '/api/snapshot', { headers: { Origin: 'https://external.test' } })).status).toBe(403);
      expect((await fetch(handle.url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
      expect((await fetch(handle.url, { headers: { Origin: handle.url } })).status).toBe(200);
    } finally {
      await handle.close();
    }
  });

  it('uses an available port when the default is occupied', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(4173, '127.0.0.1', resolve));
    try {
      const handle = await startUiServer({ root: await makeTempWorkspace() });
      try {
        expect(handle.port).not.toBe(4173);
      } finally {
        await handle.close();
      }
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('returns fixed errors, rejects malformed paths and caps Markdown preview size', async () => {
    const root = await makeTempWorkspace();
    const { deliveryId } = await createSddService({ root }).createDelivery({ title: 'Limits', type: 'FEATURE_CHANGE' });
    const path = 'sdd/deliveries/' + deliveryId + '/requirement.md';
    await writeFile(join(root, path), Buffer.alloc(2 * 1024 * 1024 + 1));
    const handle = await startUiServer({ root, port: 0 });
    const snapshot = vi.spyOn(readModel, 'buildWorkspaceSnapshot').mockRejectedValueOnce(new Error(root));
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const oversized = await fetch(handle.url + '/api/deliveries/' + deliveryId + '/markdown?path=' + path);
      expect(await oversized.json()).toMatchObject({ code: 'ARTIFACT_TOO_LARGE' });
      expect((await fetch(handle.url + '/api/deliveries/%E0%A4%A/markdown')).status).toBe(400);
      await rm(join(root, path));
      await symlink(join(root, '.sdd/private.md'), join(root, path));
      const unsafe = await fetch(handle.url + '/api/deliveries/' + deliveryId + '/markdown?path=' + path);
      expect(unsafe.status).toBe(400);
      const unsafeBody = await unsafe.text();
      expect(unsafeBody).toContain('PROJECT_PATH_UNSAFE');
      expect(unsafeBody).not.toContain(root);
      const failed = await fetch(handle.url + '/api/snapshot');
      expect(failed.status).toBe(500);
      const body = await failed.text();
      expect(body).toContain('UI_INTERNAL_ERROR');
      expect(body).not.toContain(root);
      expect(stderr).toHaveBeenCalled();
    } finally {
      snapshot.mockRestore();
      stderr.mockRestore();
      await handle.close();
    }
  });

  it('shares one snapshot per change burst among concurrent consumers', async () => {
    const handle = await startUiServer({ root: await makeTempWorkspace(), port: 0 });
    const build = vi.spyOn(readModel, 'buildWorkspaceSnapshot');
    const abort = new AbortController();
    try {
      const read = () => fetch(handle.url + '/api/snapshot').then((res) => res.json());
      const first = await Promise.all([read(), read(), read()]);
      expect(first[1]).toEqual(first[0]);
      expect(build).toHaveBeenCalledTimes(1);
      const streams = await Promise.all(Array.from({ length: 3 }, () => fetch(handle.url + '/api/events', { signal: abort.signal })));
      for (let index = 0; index < 10; index++) handle.notifyChange();
      await Promise.all(streams.map(async (stream) => {
        const reader = stream.body!.getReader();
        let chunk: string;
        do {
          chunk = new TextDecoder().decode((await reader.read()).value);
        } while (!chunk.includes('event: update'));
        reader.releaseLock();
        await read();
      }));
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      abort.abort();
      build.mockRestore();
      await handle.close();
    }
  });

  it('rebuilds an expired snapshot even when no change event arrives', async () => {
    const handle = await startUiServer({ root: await makeTempWorkspace(), port: 0 });
    const now = vi.spyOn(Date, 'now');
    const build = vi.spyOn(readModel, 'buildWorkspaceSnapshot');
    try {
      const read = () => fetch(handle.url + '/api/snapshot').then((res) => res.json());
      const first = await read();
      build.mockResolvedValueOnce({ ...first, workspace: { ...first.workspace, name: 'Updated workspace' } });
      now.mockReturnValue(Date.now() + 6_000);
      const [left, right] = await Promise.all([read(), read()]);
      expect(left.workspace.name).toBe('Updated workspace');
      expect(left).toEqual(right);
      expect(build).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
      build.mockRestore();
      await handle.close();
    }
  });

  it('uses a fresh script nonce per page', async () => {
    const handle = await startUiServer({ root: await makeTempWorkspace(), port: 0 });
    try {
      const first = await fetch(handle.url);
      const second = await fetch(handle.url);
      const nonce = first.headers.get('content-security-policy')?.match(/script-src 'nonce-([^']+)'/)?.[1];
      expect(nonce).toBeTruthy();
      expect(await first.text()).toContain('<script nonce="' + nonce + '">');
      expect(second.headers.get('content-security-policy')).not.toContain(nonce);
    } finally {
      await handle.close();
    }
  });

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
      while (!received.includes('test-trigger')) {
        const chunk = await reader.read();
        received += decoder.decode(chunk.value, { stream: true });
      }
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
