import { canCreateFileSymlinks } from '../helpers/file-symlinks.js';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkPresets, defaultProjectConfig, gradleWrapperFile, readProjectConfig, resolveProjectCheckCommands, writeProjectConfig } from '../../src/config/project-config.js';
import { LocalDeliveryRepository, LocalEventRepository } from '../../src/storage/local-repositories.js';
import { createSddService } from '../../src/workflow/service.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-config-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('project configuration and repository enumeration', () => {
  it('reads the default initialized configuration', async () => {
    const root = await createRoot();
    await createSddService({ root }).init();

    await expect(readProjectConfig(root)).resolves.toEqual({
      version: 1,
      execution: { method: 'native', delegation: 'auto' },
      checks: {
        test: ['npm', 'test'],
        typecheck: ['npm', 'run', 'typecheck'],
        build: ['npm', 'run', 'build'],
      },
    });
  });

  it('round-trips an optional approval policy and rejects unknown strengths', async () => {
    const root = await createRoot();
    const config = { ...defaultProjectConfig, approval: { minimumConfirmation: 'strong' } } as const;
    await writeProjectConfig(root, config);
    await expect(readProjectConfig(root)).resolves.toEqual(config);
    const path = join(root, '.sdd/config.yaml');
    await writeFile(path, (await readFile(path, 'utf8')).replace('strong', 'strict'));
    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('rejects an unsupported execution strategy', async () => {
    const root = await createRoot();
    const configDirectory = join(root, '.sdd');
    await mkdir(configDirectory, { recursive: true });
    await writeFile(join(configDirectory, 'config.yaml'), 'version: 1\nexecution:\n  strategy: remote\n');

    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('rejects a configuration that changes the fixed CI command arrays', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), 'version: 1\nexecution:\n  strategy: auto\nchecks:\n  test: [npm, run, test]\n  typecheck: [npm, run, typecheck]\n  build: [npm, run, build]\n');

    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('supports allowlisted multi-language check presets while rejecting arbitrary commands', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();

    const maven = await service.setCheckPreset({ preset: 'maven' });
    expect(maven.checks).toEqual({
      test: ['mvn', 'test'],
      typecheck: ['mvn', 'test-compile'],
      build: ['mvn', 'package', '-DskipTests'],
    });
    await expect(readProjectConfig(root)).resolves.toMatchObject({
      checks: {
        test: ['mvn', 'test'],
        typecheck: ['mvn', 'test-compile'],
        build: ['mvn', 'package', '-DskipTests'],
      },
    });

    const go = await service.setCheckPreset({ preset: 'go' });
    expect(go.checks).toEqual({
      test: ['go', 'test', './...'],
      typecheck: ['go', 'vet', './...'],
      build: ['go', 'build', './...'],
    });

    await writeFile(join(root, '.sdd/config.yaml'), [
      'version: 1',
      'execution:',
      '  method: native',
      '  delegation: auto',
      'checks:',
      '  test: [sh, -c, "echo pwned"]',
      '  typecheck: [go, vet, ./...]',
      '  build: [go, build, ./...]',
      '',
    ].join('\n'));
    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('resolves the Gradle wrapper for Windows without changing the portable configuration', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    const { checks } = await service.setCheckPreset({ preset: 'gradle' });

    expect(gradleWrapperFile('win32')).toBe('gradlew.bat');
    expect(resolveProjectCheckCommands(checks, 'win32')).toEqual({
      test: ['.\\gradlew.bat', 'test'],
      typecheck: ['.\\gradlew.bat', 'compileJava', 'compileTestJava'],
      build: ['.\\gradlew.bat', 'build', '-x', 'test'],
    });
    expect(resolveProjectCheckCommands(checks, 'linux')).toEqual(checkPresets.gradle);
    expect(resolveProjectCheckCommands(checkPresets.go, 'win32')).toEqual(checkPresets.go);
    expect((await readProjectConfig(root)).checks.test).toEqual(['./gradlew', 'test']);
  });

  it('rejects conflicting logical Skill aliases and invalid writes without replacing the config', async () => {
    const root = await createRoot();
    await writeProjectConfig(root, defaultProjectConfig);
    const path = join(root, '.sdd/config.yaml');
    const original = await readFile(path, 'utf8');
    await expect(writeProjectConfig(root, { ...defaultProjectConfig, version: 2 as never })).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
    await expect(readFile(path, 'utf8')).resolves.toBe(original);
    await writeFile(path, `${original}logicalSkills: {}\nlogical_skills: {}\n`);
    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('reads a strict snake_case logical_skills override from project configuration', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), [
      'version: 1',
      'execution:',
      '  strategy: auto',
      'logical_skills:',
      '  implementation:',
      '    provider: superpowers',
      '    skills:',
      '      - test-driven-development',
      'checks:',
      '  test: [npm, test]',
      '  typecheck: [npm, run, typecheck]',
      '  build: [npm, run, build]',
      '',
    ].join('\n'));

    await expect(readProjectConfig(root)).resolves.toMatchObject({
      logicalSkills: {
        implementation: { provider: 'superpowers', skills: ['test-driven-development'] },
      },
    });
  });

  it('normalizes one logical skill written as skill into the runtime skills array', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), [
      'version: 1', 'execution:', '  strategy: auto', 'logical_skills:',
      '  implementation-plan:', '    provider: superpowers', '    skill: writing-plans',
      'checks:', '  test: [npm, test]', '  typecheck: [npm, run, typecheck]', '  build: [npm, run, build]', '',
    ].join('\n'));

    await expect(readProjectConfig(root)).resolves.toMatchObject({
      logicalSkills: { 'implementation-plan': { provider: 'superpowers', skills: ['writing-plans'] } },
    });
  });

  it('rejects invalid logical skill provider and duplicate route skills', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), [
      'version: 1',
      'execution:',
      '  strategy: auto',
      'logical_skills:',
      '  implementation:',
      '    provider: other',
      '    skills: [test-driven-development, test-driven-development]',
      'checks:',
      '  test: [npm, test]',
      '  typecheck: [npm, run, typecheck]',
      '  build: [npm, run, build]',
      '',
    ].join('\n'));

    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('rejects a skill-plus-skills route and Provider skill combinations outside the PRD route contract', async () => {
    const root = await createRoot();
    await mkdir(join(root, '.sdd'), { recursive: true });
    await writeFile(join(root, '.sdd/config.yaml'), [
      'version: 1', 'execution:', '  strategy: auto', 'logical_skills:',
      '  requirement-analysis:', '    provider: team-sdd', '    skill: writing-plans', '    skills: [requirement]',
      'checks:', '  test: [npm, test]', '  typecheck: [npm, run, typecheck]', '  build: [npm, run, build]', '',
    ].join('\n'));

    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'INVALID_PROJECT_CONFIG' });
  });

  it('rejects a symlinked configuration directory before init writes outside the repository', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await symlink(outside, join(root, '.sdd'), process.platform === 'win32' ? 'junction' : 'dir');

    await expect(createSddService({ root }).init()).rejects.toMatchObject({ code: 'PROJECT_CONFIG_PATH_UNSAFE' });
    await expect(readFile(join(outside, 'config.yaml'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects config set when the existing .sdd directory is a symlink', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    await mkdir(join(outside, '.sdd'), { recursive: true });
    await writeProjectConfig(outside, defaultProjectConfig);
    await symlink(join(outside, '.sdd'), join(root, '.sdd'), process.platform === 'win32' ? 'junction' : 'dir');
    const before = await readFile(join(outside, '.sdd/config.yaml'), 'utf8');

    await expect(createSddService({ root }).setExecutionStrategy({ strategy: 'subagent' }))
      .rejects.toMatchObject({ code: 'PROJECT_CONFIG_PATH_UNSAFE' });
    await expect(readFile(join(outside, '.sdd/config.yaml'), 'utf8')).resolves.toBe(before);
  });

  it('rejects a non-directory .sdd path before writing configuration', async () => {
    const root = await createRoot();
    await writeFile(join(root, '.sdd'), 'sentinel\n');

    await expect(writeProjectConfig(root, defaultProjectConfig)).rejects.toMatchObject({ code: 'PROJECT_CONFIG_PATH_UNSAFE' });
    await expect(readFile(join(root, '.sdd'), 'utf8')).resolves.toBe('sentinel\n');
  });

  it.skipIf(!canCreateFileSymlinks)('rejects a symlinked config file during reads and writes without changing its target', async () => {
    const root = await createRoot();
    const outside = await createRoot();
    const outsideConfig = join(outside, 'config.yaml');
    await mkdir(join(root, '.sdd'));
    await writeFile(outsideConfig, 'outside config sentinel\n');
    await symlink(outsideConfig, join(root, '.sdd/config.yaml'));

    await expect(readProjectConfig(root)).rejects.toMatchObject({ code: 'PROJECT_CONFIG_PATH_UNSAFE' });
    await expect(writeProjectConfig(root, defaultProjectConfig)).rejects.toMatchObject({ code: 'PROJECT_CONFIG_PATH_UNSAFE' });
    await expect(readFile(outsideConfig, 'utf8')).resolves.toBe('outside config sentinel\n');
  });

  it('lists persisted Delivery IDs in sorted order and reads their JSONL events', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const deliveries = new LocalDeliveryRepository(root);
    const events = new LocalEventRepository(root);
    await service.createDelivery({ id: 'DLV-002', title: 'Accounts', type: 'APPLICATION_INIT' });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });

    await expect(deliveries.listIds()).resolves.toEqual(['DLV-001', 'DLV-002']);
    await expect(events.read('DLV-001')).resolves.toEqual([expect.objectContaining({ type: 'delivery.created' })]);
  });

  it('returns no Delivery IDs when the delivery directory is missing', async () => {
    await expect(new LocalDeliveryRepository(await createRoot()).listIds()).resolves.toEqual([]);
  });

  it('propagates non-missing Delivery directory errors', async () => {
    const root = await createRoot();
    const deliveryParent = join(root, 'sdd');
    await mkdir(deliveryParent, { recursive: true });
    await writeFile(join(deliveryParent, 'deliveries'), 'not a directory');

    await expect(new LocalDeliveryRepository(root).listIds()).rejects.toMatchObject({ code: 'PROJECT_PATH_UNSAFE' });
  });

  it('rejects malformed JSONL workflow event rows', async () => {
    const root = await createRoot();
    const eventDirectory = join(root, '.sdd/events');
    await mkdir(eventDirectory, { recursive: true });
    await writeFile(join(eventDirectory, 'DLV-001.jsonl'), '{not-json}\n');

    await expect(new LocalEventRepository(root).read('DLV-001')).rejects.toMatchObject({ code: 'INVALID_EVENT_LOG' });
  });

  it('reports physical JSONL line numbers for schema-invalid event rows', async () => {
    const root = await createRoot();
    const eventDirectory = join(root, '.sdd/events');
    await mkdir(eventDirectory, { recursive: true });
    await writeFile(join(eventDirectory, 'DLV-001.jsonl'), '\n{}\n');

    await expect(new LocalEventRepository(root).read('DLV-001')).rejects.toThrow('row 2');
  });
});
