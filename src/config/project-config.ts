import { replaceTextFile } from '../storage/atomic-write.js';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { DomainError } from '../domain/errors.js';
import { confirmationStrengths, type ConfirmationStrength, executionDelegations, executionMethods, type ExecutionDelegation, type ExecutionMethod } from '../domain/types.js';
import { defaultLogicalSkillRoutes, selectableLogicalSkillSkills, skillProviders, type LogicalSkillRouteOverrides } from '../runtime/skill-routes.js';

export const defaultMinimumConfirmation: ConfirmationStrength = 'medium';

export const checkPresetNames = ['node', 'maven', 'gradle', 'go', 'python', 'dotnet'] as const;
export type CheckPreset = (typeof checkPresetNames)[number];

export const projectCheckManifests = {
  node: { pattern: /^package\.json$/, artifact: 'package.json' },
  maven: { pattern: /^pom\.xml$/, artifact: 'pom.xml' },
  gradle: { pattern: /^build\.gradle(?:\.kts)?$/, artifact: 'build.gradle' },
  go: { pattern: /^go\.mod$/, artifact: 'go.mod' },
  python: { pattern: /^(?:pyproject\.toml|requirements\.txt|setup\.py)$/, artifact: 'pyproject.toml' },
  dotnet: { pattern: /\.(?:csproj|slnx?)$/i, artifact: '*.csproj' },
} satisfies Record<CheckPreset, { pattern: RegExp; artifact: string }>;

export async function detectProjectCheckPresets(root: string): Promise<CheckPreset[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return [];
  });
  return checkPresetNames.filter((preset) => entries.some((entry) => entry.isFile() && projectCheckManifests[preset].pattern.test(entry.name)));
}

export type ProjectChecks = {
  test: readonly [string, ...string[]];
  typecheck: readonly [string, ...string[]];
  build: readonly [string, ...string[]];
};

export const checkPresets: Record<CheckPreset, ProjectChecks> = {
  node: {
    test: ['npm', 'test'],
    typecheck: ['npm', 'run', 'typecheck'],
    build: ['npm', 'run', 'build'],
  },
  maven: {
    test: ['mvn', 'test'],
    typecheck: ['mvn', 'test-compile'],
    build: ['mvn', 'package', '-DskipTests'],
  },
  gradle: {
    test: ['./gradlew', 'test'],
    typecheck: ['./gradlew', 'compileJava', 'compileTestJava'],
    build: ['./gradlew', 'build', '-x', 'test'],
  },
  go: {
    test: ['go', 'test', './...'],
    typecheck: ['go', 'vet', './...'],
    build: ['go', 'build', './...'],
  },
  python: {
    test: ['pytest'],
    typecheck: ['mypy', '.'],
    build: ['python3', '-m', 'compileall', '.'],
  },
  dotnet: {
    test: ['dotnet', 'test'],
    typecheck: ['dotnet', 'build', '--no-restore'],
    build: ['dotnet', 'build'],
  },
};

function tupleEquals(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function detectCheckPreset(checks: ProjectChecks): CheckPreset | undefined {
  return checkPresetNames.find((preset) => {
    const candidate = checkPresets[preset];
    return tupleEquals(checks.test, candidate.test)
      && tupleEquals(checks.typecheck, candidate.typecheck)
      && tupleEquals(checks.build, candidate.build);
  });
}

export function gradleWrapperFile(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'gradlew.bat' : 'gradlew';
}

// The persisted preset is platform-neutral; resolve its executable at the point of use.
export function resolveProjectCheckCommands(checks: ProjectChecks, platform: NodeJS.Platform = process.platform): ProjectChecks {
  if (platform !== 'win32' || detectCheckPreset(checks) !== 'gradle') return checks;
  const wrapper = `.\\${gradleWrapperFile(platform)}`;
  return {
    test: [wrapper, ...checks.test.slice(1)],
    typecheck: [wrapper, ...checks.typecheck.slice(1)],
    build: [wrapper, ...checks.build.slice(1)],
  };
}

export type ProjectExecutionStrategy = ExecutionDelegation;
export type ProjectConfig = {
  version: 1;
  execution: { method: ExecutionMethod; delegation: ExecutionDelegation };
  approval?: { minimumConfirmation: ConfirmationStrength };
  logicalSkills?: LogicalSkillRouteOverrides;
  checks: ProjectChecks;
};

const logicalSkillRouteSchema = z.preprocess((raw) => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  if (!('skill' in input)) return raw;
  if ('skills' in input) return raw;
  const { skill, ...rest } = input;
  return { ...rest, skills: [skill] };
}, z.object({
  provider: z.enum(skillProviders),
  skills: z.array(z.string().min(1)).min(1).superRefine((skills, context) => {
    if (new Set(skills).size !== skills.length) {
      context.addIssue({ code: 'custom', message: 'Logical Skill route skills must not contain duplicates' });
    }
  }),
}).strict());

const logicalSkillsSchema = z.object({
  'requirement-analysis': logicalSkillRouteSchema.optional(),
  'technical-design': logicalSkillRouteSchema.optional(),
  'spec-split': logicalSkillRouteSchema.optional(),
  'implementation-plan': logicalSkillRouteSchema.optional(),
  implementation: logicalSkillRouteSchema.optional(),
  verification: logicalSkillRouteSchema.optional(),
}).strict().superRefine((overrides, context) => {
  for (const [logicalSkill, route] of Object.entries(overrides)) {
    if (!route) continue;
    const expected = defaultLogicalSkillRoutes[logicalSkill as keyof typeof defaultLogicalSkillRoutes];
    if (route.provider !== expected.provider) {
      context.addIssue({ code: 'custom', path: [logicalSkill, 'provider'], message: `Logical Skill ${logicalSkill} must use Provider ${expected.provider}` });
    }
    if (route.skills.some((skill) => !selectableLogicalSkillSkills[logicalSkill as keyof typeof selectableLogicalSkillSkills].includes(skill))) {
      context.addIssue({ code: 'custom', path: [logicalSkill, 'skills'], message: `Logical Skill ${logicalSkill} contains a Skill outside its PRD route` });
    }
  }
});

/**
 * `execution.strategy` is the pre-existing name for the delegation axis. It stays readable as a
 * legacy alias so existing project configuration keeps working; the canonical shape written back
 * is `method` plus `delegation`.
 */
const executionSchema = z.preprocess((raw) => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  if (!('strategy' in input)) return raw;
  if ('delegation' in input) return raw;
  const { strategy, ...rest } = input;
  return { ...rest, delegation: strategy };
}, z.object({
  method: z.enum(executionMethods).default('superpowers'),
  delegation: z.enum(executionDelegations).default('auto'),
}).strict());

const nonEmptyCommandSchema = z.tuple([z.string().min(1)]).rest(z.string().min(1));

const checksSchema = z.object({
  test: nonEmptyCommandSchema,
  typecheck: nonEmptyCommandSchema,
  build: nonEmptyCommandSchema,
}).strict().superRefine((checks, context) => {
  if (!detectCheckPreset(checks)) {
    context.addIssue({
      code: 'custom',
      message: `Checks must match an allowlisted Team SDD preset (${checkPresetNames.join(', ')})`,
    });
  }
});

const rawProjectConfigSchema = z.object({
  version: z.literal(1),
  execution: executionSchema,
  approval: z.object({ minimumConfirmation: z.enum(confirmationStrengths) }).strict().optional(),
  logicalSkills: logicalSkillsSchema.optional(),
  checks: checksSchema,
}).strict();

const projectConfigSchema = z.preprocess((raw) => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  if (!('logical_skills' in input) || 'logicalSkills' in input) return raw;

  const { logical_skills: logicalSkills, ...rest } = input;
  return { ...rest, logicalSkills };
}, rawProjectConfigSchema);

export const defaultProjectConfig: ProjectConfig = {
  version: 1,
  execution: { method: 'native', delegation: 'auto' },
  checks: checkPresets.node,
};

function configPath(root: string): string {
  return join(root, '.sdd', 'config.yaml');
}

async function assertProjectConfigPathsSafe(root: string): Promise<void> {
  const paths = [
    { path: join(root, '.sdd'), kind: 'directory' },
    { path: configPath(root), kind: 'file' },
  ] as const;
  for (const { path, kind } of paths) {
    try {
      const metadata = await lstat(path);
      if (metadata.isSymbolicLink() || (kind === 'directory' ? !metadata.isDirectory() : !metadata.isFile())) {
        throw new DomainError('PROJECT_CONFIG_PATH_UNSAFE', `Project configuration ${kind} must be a real ${kind}: ${path}`);
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export async function readProjectConfig(root: string): Promise<ProjectConfig> {
  await assertProjectConfigPathsSafe(root);
  let raw: unknown;
  try {
    raw = parse(await readFile(configPath(root), 'utf8'));
  } catch (error) {
    throw new DomainError('INVALID_PROJECT_CONFIG', `Unable to read project configuration: ${String(error)}`);
  }

  const result = projectConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new DomainError('INVALID_PROJECT_CONFIG', `Invalid project configuration: ${result.error.issues[0]?.message ?? 'unknown schema error'}`);
  }
  return result.data;
}

export type InitializedChecks = {
  preset: CheckPreset;
  source: 'existing' | 'explicit' | 'detected' | 'default';
};

export async function initializeProjectConfig(root: string, requestedPreset?: CheckPreset): Promise<InitializedChecks> {
  if (requestedPreset !== undefined && !checkPresetNames.includes(requestedPreset)) {
    throw new DomainError('CHECK_PRESET_UNSUPPORTED', `Unsupported check preset. Choose one of: ${checkPresetNames.join(', ')}.`);
  }

  async function readExistingChecks(): Promise<InitializedChecks> {
    const config = await readProjectConfig(root);
    const preset = detectCheckPreset(config.checks) ?? 'node';
    if (requestedPreset !== undefined && requestedPreset !== preset) {
      throw new DomainError('CHECK_PRESET_ALREADY_CONFIGURED', `checks.preset is already ${preset}. To change it, run npx sdd config set checks.preset ${requestedPreset}.`);
    }
    return { preset, source: 'existing' };
  }

  await assertProjectConfigPathsSafe(root);
  const existing = await lstat(configPath(root)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  });
  if (existing) return readExistingChecks();

  const candidates = requestedPreset === undefined ? await detectProjectCheckPresets(root) : [];
  if (candidates.length > 1) {
    throw new DomainError('CHECK_PRESET_AMBIGUOUS', `Multiple check presets match root project manifests: ${candidates.join(', ')}. Rerun init with --checks-preset <preset> to select one.`);
  }
  const preset = requestedPreset ?? candidates[0] ?? 'node';
  const source = requestedPreset !== undefined ? 'explicit' : candidates.length > 0 ? 'detected' : 'default';
  try {
    await writeProjectConfig(root, { ...defaultProjectConfig, checks: checkPresets[preset] }, 'wx');
    return { preset, source };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return readExistingChecks();
  }
}

export async function writeProjectConfig(root: string, config: ProjectConfig, flag = 'w'): Promise<void> {
  const directory = join(root, '.sdd');
  await assertProjectConfigPathsSafe(root);
  await mkdir(directory, { recursive: true });
  await assertProjectConfigPathsSafe(root);
  const { logicalSkills, ...base } = config;
  const document = logicalSkills === undefined
    ? base
    : { ...base, logical_skills: logicalSkills };
  const validated = projectConfigSchema.safeParse(document);
  if (!validated.success) throw new DomainError('INVALID_PROJECT_CONFIG', `Invalid project configuration: ${validated.error.issues[0]?.message}`);
  const text = stringify(document);
  if (flag === 'w') await replaceTextFile(configPath(root), text);
  else await writeFile(configPath(root), text, { encoding: 'utf8', flag });
}
