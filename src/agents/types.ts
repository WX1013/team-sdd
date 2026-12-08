import type { ApprovalAskHost, ApprovalAskRule } from './approval-permissions.js';

export const agentNames = ['claude', 'codex', 'codebuddy', 'cursor'] as const;
export const domainSkillNames = ['zbp-aio-integration', 'zbp-message-integration'] as const;

export type AgentName = (typeof agentNames)[number];
export type AgentSelection = readonly AgentName[];
export type DomainSkillName = (typeof domainSkillNames)[number];
export type DomainSkillSelection = readonly DomainSkillName[];

export type ManagedConfigEntries = {
  mcp?: boolean;
  cursorMcp?: boolean;
  approvalAsk?: Partial<Record<ApprovalAskHost, ApprovalAskRule[]>>;
  claudeGuardHook?: boolean;
  claudeGuardHookPortable?: boolean;
  codexMarketplace?: boolean;
};

export type AgentInstallManifest = {
  version: 1;
  domainSkills?: DomainSkillSelection;
  managedEntries?: ManagedConfigEntries;
  files: Record<string, { sha256: string; agent: AgentName | 'shared' }>;
};

export type ProjectAgentSyncResult = {
  installed: readonly string[];
  unchanged: readonly string[];
  warnings: readonly string[];
};

export type ProjectAgentInspection = {
  path: string;
  status: 'present' | 'missing' | 'conflict';
};

export type ProjectAgentRemoveResult = {
  removed: readonly string[];
  skipped: readonly string[];
};

export type ProjectAgentInstaller = {
  sync(input: { root: string; agents: AgentSelection; domainSkills?: DomainSkillSelection }): Promise<ProjectAgentSyncResult>;
  inspect(input: { root: string; agents: AgentSelection; domainSkills?: DomainSkillSelection }): Promise<readonly ProjectAgentInspection[]>;
  remove(input: { root: string; agents: AgentSelection }): Promise<ProjectAgentRemoveResult>;
  prune(input: { root: string }): Promise<ProjectAgentRemoveResult>;
};
