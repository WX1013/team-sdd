import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { ErrorCode, McpError, type PrimitiveSchemaDefinition } from '@modelcontextprotocol/sdk/types.js';
import { hasClaudeApprovalAskRules } from '../agents/approval-permissions.js';
import { DomainError } from '../domain/errors.js';
import type { HumanConfirmer } from './confirmation.js';
import { packageVersion } from '../package-info.js';
import {
  approveInputSchema,
  assessDesignInputSchema,
  contextInputSchema,
  createToolHandlers,
  decideDesignInputSchema,
  doctorInputSchema,
  inspectInputSchema,
  listInputSchema,
  newInputSchema,
  nextInputSchema,
  selectExecutionInputSchema,
  specCreateInputSchema,
  specUpdateInputSchema,
  specRemoveInputSchema,
  statusInputSchema,
  submitInputSchema,
  templateInputSchema,
  verifyInputSchema,
} from './tools.js';

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const idempotentMutationAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const mutationAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

function jsonResult(value: { ok: boolean }) {
  return { ...(value.ok ? {} : { isError: true }), content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

const approvalConfirmationTimeoutMs = 10 * 60 * 1_000;

function hostConfirmer(server: McpServer, workspaceRoot: string, options: RequestOptions): HumanConfirmer {
  return async (request, root) => {
    if (!server.server.getClientCapabilities()?.elicitation?.form) {
      const client = server.server.getClientVersion();
      return client?.name === 'claude-code' && await hasClaudeApprovalAskRules(root, workspaceRoot)
        ? { status: 'host-permission' }
        : { status: 'unsupported' };
    }

    const properties: Record<string, PrimitiveSchemaDefinition> = {
      decision: { type: 'string', title: 'Decision', enum: ['approve', 'reject'] },
      approvedBy: { type: 'string', title: 'Approver', minLength: 1, default: request.suggestedApprover },
    };
    let message: string;
    if (request.kind === 'approval') {
      const { preview } = request;
      message = [
        `Confirm ${preview.artifact} approval for ${preview.deliveryId} — ${preview.deliveryTitle}`,
        ...preview.paths,
        `SHA-256: ${preview.hash.slice(7, 15)}`,
        `Existing current approval: ${preview.existingCurrent ? 'yes' : 'no'}`,
      ].join('\n');
    } else {
      message = `Confirm the Design decision for ${request.deliveryId} — ${request.title}`;
      properties.required = { type: 'boolean', title: 'Design required', default: request.suggestedRequired };
      properties.reason = { type: 'string', title: 'Reason', minLength: 1, default: request.suggestedReason };
    }

    let response;
    try {
      response = await server.server.elicitInput({
        mode: 'form', message,
        requestedSchema: { type: 'object', properties, required: Object.keys(properties) },
      }, { ...options, timeout: approvalConfirmationTimeoutMs });
    } catch (error) {
      if (options.signal?.aborted) return { status: 'cancelled' };
      if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
        throw new DomainError('APPROVAL_CONFIRMATION_TIMEOUT', 'The approval confirmation expired. Review the current artifact and start a new confirmation, or use an interactive terminal.');
      }
      throw error;
    }
    if (response.action === 'cancel' || options.signal?.aborted) return { status: 'cancelled' };
    if (response.action === 'decline' || response.content?.decision === 'reject') return { status: 'declined' };
    const { decision, approvedBy, required, reason } = response.content ?? {};
    if (decision !== 'approve' || typeof approvedBy !== 'string' || !approvedBy.trim()) {
      throw new DomainError('APPROVAL_CONFIRMATION_INVALID', 'The confirmation form must contain an explicit approval and an approver.');
    }
    return {
      status: 'confirmed', confirmation: 'elicitation', approvedBy: approvedBy.trim(),
      ...(typeof required === 'boolean' && { required }),
      ...(typeof reason === 'string' && { reason }),
    };
  };
}

export function createMcpServer(workspaceRoot = process.env.CLAUDE_PROJECT_DIR || process.cwd()): McpServer {
  const server = new McpServer({ name: 'team-sdd', version: packageVersion });
  const tools = createToolHandlers();

  server.registerTool('sdd_list', {
    title: 'List Team SDD deliveries',
    description: 'List all Team SDD Deliveries and their current states in the explicit repository root.',
    inputSchema: listInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_list(input)));
  server.registerTool('sdd_select_execution', {
    title: 'Select Delivery execution',
    description: 'Record a developer-authorized execution method and implementation delegation once per Delivery; independent Spec review remains mandatory.',
    inputSchema: selectExecutionInputSchema,
    annotations: idempotentMutationAnnotations,
  }, async (input) => jsonResult(await tools.sdd_select_execution(input)));
  server.registerTool('sdd_new', {
    title: 'Create Team SDD delivery',
    description: 'Create a new Team SDD Delivery. Omit id to allocate a numbered Delivery ID. The result includes deliveryId.',
    inputSchema: newInputSchema,
    annotations: mutationAnnotations,
  }, async (input) => jsonResult(await tools.sdd_new(input)));
  server.registerTool('sdd_spec_create', {
    title: 'Create Team SDD Spec Pack',
    description: 'Create a Spec Pack and its canonical spec.md template for a Delivery in SPEC state.',
    inputSchema: specCreateInputSchema,
    annotations: mutationAnnotations,
  }, async (input) => jsonResult(await tools.sdd_spec_create(input)));
  server.registerTool('sdd_spec_update', {
    title: 'Update Team SDD Spec Pack',
    description: 'Update a Spec Pack title and dependencies or synchronize documented acceptance criteria during SPEC.',
    inputSchema: specUpdateInputSchema,
    annotations: mutationAnnotations,
  }, async (input) => jsonResult(await tools.sdd_spec_update(input)));
  server.registerTool('sdd_spec_remove', {
    title: 'Archive Team SDD Spec Pack',
    description: 'Remove a Spec Pack from a Delivery in SPEC and archive its files. Packs with dependents cannot be removed.',
    inputSchema: specRemoveInputSchema,
    annotations: { ...mutationAnnotations, destructiveHint: true },
  }, async (input) => jsonResult(await tools.sdd_spec_remove(input)));
  server.registerTool('sdd_status', {
    title: 'Get Team SDD status',
    description: 'Read Delivery status. Omit deliveryId to select the sole unfinished Delivery.',
    inputSchema: statusInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_status(input)));
  server.registerTool('sdd_next', {
    title: 'Get next Team SDD activity',
    description: 'Read the next Engine-directed activity and its blockers. Omit deliveryId to select the sole unfinished Delivery.',
    inputSchema: nextInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_next(input)));
  server.registerTool('sdd_verify', {
    title: 'Verify Team SDD Gate',
    description: 'Evaluate the current Gate without mutating workflow state.',
    inputSchema: verifyInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_verify(input)));
  server.registerTool('sdd_inspect', {
    title: 'Inspect Team SDD delivery',
    description: 'Inspect Delivery metadata, active Spec Pack, approval validity (approvalsCurrent), and next context without mutating state.',
    inputSchema: inspectInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_inspect(input)));
  server.registerTool('sdd_doctor', {
    title: 'Diagnose Team SDD repository',
    description: 'Run read-only Team SDD repository, Agent adapter, and Git Hook diagnostics without applying fixes.',
    inputSchema: doctorInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_doctor(input)));
  server.registerTool('sdd_template', {
    title: 'Render Team SDD artifact template',
    description: 'Render a canonical requirement, design, spec, plan, or check artifact template for a Delivery.',
    inputSchema: templateInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_template(input)));
  server.registerTool('sdd_approve', {
    title: 'Approve Team SDD artifact',
    description: 'Call only after the user expresses approval intent. The host prompts the user to confirm the artifact and hash when forms are supported.',
    inputSchema: approveInputSchema,
    annotations: mutationAnnotations,
  }, async (input, { signal, requestId }) => jsonResult(await createToolHandlers({
    confirm: hostConfirmer(server, workspaceRoot, { signal, relatedRequestId: requestId }),
  }).sdd_approve(input)));
  server.registerTool('sdd_submit_artifact', {
    title: 'Submit Team SDD artifact',
    description: 'Submit an artifact and evidence through Core Gate evaluation.',
    inputSchema: submitInputSchema,
    annotations: mutationAnnotations,
  }, async (input) => jsonResult(await tools.sdd_submit_artifact(input)));
  server.registerTool('sdd_get_context', {
    title: 'Get Team SDD Agent Context',
    description: 'Get Engine-governed agent instructions, paths, and blockers. Omit deliveryId to select the sole unfinished Delivery.',
    inputSchema: contextInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_get_context(input)));
  server.registerTool('sdd_assess_design', {
    title: 'Assess Team SDD Design need',
    description: 'Recommend whether a feature change needs Design without changing state.',
    inputSchema: assessDesignInputSchema,
    annotations: readOnlyAnnotations,
  }, async (input) => jsonResult(await tools.sdd_assess_design(input)));
  server.registerTool('sdd_decide_design', {
    title: 'Record human Team SDD Design decision',
    description: 'Call only after the user expresses intent to confirm the Design decision. A supported host prompts the user to confirm or edit the decision.',
    inputSchema: decideDesignInputSchema,
    annotations: mutationAnnotations,
  }, async (input, { signal, requestId }) => jsonResult(await createToolHandlers({
    confirm: hostConfirmer(server, workspaceRoot, { signal, relatedRequestId: requestId }),
  }).sdd_decide_design(input)));

  return server;
}

export async function startMcpStdioServer(): Promise<void> {
  await createMcpServer().connect(new StdioServerTransport());
}
