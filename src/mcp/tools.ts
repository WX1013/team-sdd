import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { createAgentContextService } from '../workflow/agent-context-service.js';
import { createSddService } from '../workflow/service.js';
import { DomainError } from '../domain/errors.js';
import { executionMethods, executionDelegations, designImpacts, parseDeliveryId, parseSpecId } from '../domain/types.js';
import { renderArtifactTemplate } from '../skills/registry.js';
import { gitUserName } from '../integrations/git-identity.js';
import type { HumanConfirmer, HumanConfirmationResult } from './confirmation.js';
import { toolError, type ToolResult } from './types.js';

const rootSchema = z.string().refine(isAbsolute, 'root must be an absolute path');
const deliveryIdSchema = z.string().regex(/^DLV-[A-Za-z0-9][A-Za-z0-9_-]*$/).transform(parseDeliveryId);
const specIdSchema = z.string().regex(/^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/).transform(parseSpecId);

export const rootOnlyInputSchema = z.object({ root: rootSchema }).strict();
const deliveryInputSchema = rootOnlyInputSchema.extend({ deliveryId: deliveryIdSchema });
export const statusInputSchema = deliveryInputSchema.extend({ deliveryId: deliveryIdSchema.optional() });
const capabilitiesSchema = z.object({
  skills: z.boolean().optional(), slashCommands: z.boolean().optional(), subagents: z.boolean().optional(), worktrees: z.boolean().optional(),
  shell: z.boolean().optional(), fileRead: z.boolean().optional(), fileWrite: z.boolean().optional(), mcp: z.boolean().optional(),
}).strict();
export const nextInputSchema = statusInputSchema.extend({ capabilities: capabilitiesSchema.optional() }).strict();
export const verifyInputSchema = deliveryInputSchema;
export const inspectInputSchema = deliveryInputSchema;
export const doctorInputSchema = rootOnlyInputSchema;
export const listInputSchema = rootOnlyInputSchema;
export const approveInputSchema = deliveryInputSchema.extend({ artifact: z.enum(['requirement', 'design', 'spec']), approvedBy: z.string().trim().min(1).optional() }).strict();
export const newInputSchema = z.object({
  root: rootSchema,
  id: deliveryIdSchema.optional(),
  title: z.string().min(1),
  type: z.enum(['APPLICATION_INIT', 'FEATURE_CHANGE']),
}).strict();
export const specCreateInputSchema = deliveryInputSchema.extend({
  id: specIdSchema,
  title: z.string().min(1),
  dependencies: z.array(specIdSchema).optional(),
  acceptanceCriteria: z.array(z.string().regex(/^AC-\d+$/)).optional(),
}).strict();
export const specUpdateInputSchema = specCreateInputSchema.partial({ title: true });
export const specRemoveInputSchema = deliveryInputSchema.extend({ id: specIdSchema }).strict();
export const templateInputSchema = deliveryInputSchema.extend({
  kind: z.enum(['requirement', 'design', 'spec', 'plan', 'check']),
  specId: specIdSchema.optional(),
}).strict();
export const selectExecutionInputSchema = deliveryInputSchema.extend({
  method: z.enum(executionMethods), delegation: z.enum(executionDelegations), selectedBy: z.string().trim().min(1), reason: z.string().optional(),
}).strict();
export const submitInputSchema = z.object({
  root: rootSchema,
  deliveryId: deliveryIdSchema,
  kind: z.enum(['requirement', 'design', 'spec', 'plan', 'check']),
  specId: specIdSchema.optional(),
  capabilities: capabilitiesSchema.optional(),
  evidence: z.object({
    tests: z.array(z.string()).optional(), build: z.string().optional(), staticChecks: z.array(z.string()).optional(),
    integration: z.array(z.string()).optional(), regression: z.array(z.string()).optional(), deliveryAcceptance: z.array(z.string()).optional(),
  }).strict().optional(),
}).strict();
export const contextInputSchema = nextInputSchema;
export const assessDesignInputSchema = deliveryInputSchema.extend({
  impacts: z.array(z.enum(designImpacts)), reason: z.string().min(1),
}).strict();
export const decideDesignInputSchema = deliveryInputSchema.extend({
  required: z.boolean(), reason: z.string().min(1), approvedBy: z.string().trim().min(1).optional(),
}).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T | ToolResult<never> {
  const result = schema.safeParse(input);
  return result.success ? result.data : { ok: false, error: { code: 'INVALID_TOOL_INPUT', message: result.error.issues.map((issue) => issue.message).join('; ') } };
}

function resolveConfirmation(result: HumanConfirmationResult, suppliedApprover?: string) {
  if (result.status === 'confirmed') {
    return { confirmation: result.confirmation, approvedBy: result.approvedBy };
  }
  if (result.status === 'unsupported') {
    throw new DomainError('APPROVAL_CONFIRMATION_UNAVAILABLE', 'This host cannot provide a supported approval confirmation. Ask the approver to use an interactive terminal with sdd approve or sdd design decide.');
  }
  if (result.status !== 'host-permission') {
    throw new DomainError('APPROVAL_DECLINED', `Approval was ${result.status} in the host confirmation form.`);
  }
  if (!suppliedApprover) {
    throw new DomainError('APPROVER_REQUIRED', 'The host does not support confirmation forms. Supply the human-confirmed approver through a host tool permission prompt, or use an interactive terminal.');
  }
  return { confirmation: 'host-permission' as const, approvedBy: suppliedApprover };
}

export function createToolHandlers({ confirm = async () => ({ status: 'unsupported' }) }: { confirm?: HumanConfirmer } = {}) {
  return {
    async sdd_list(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(listInputSchema, input); if ('ok' in parsed) return parsed;
      try { return { ok: true, data: await createSddService({ root: parsed.root }).listDeliveries() }; } catch (error) { return toolError(error); }
    },
    async sdd_select_execution(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(selectExecutionInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).selectExecution(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_new(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(newInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).createDelivery(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_spec_create(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(specCreateInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).createSpecPack(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_spec_update(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(specUpdateInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).updateSpecPack(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_spec_remove(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(specRemoveInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).removeSpecPack(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_status(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(statusInputSchema, input); if ('ok' in parsed) return parsed;
      try { return { ok: true, data: await createSddService({ root: parsed.root }).getStatus({ deliveryId: parsed.deliveryId }) }; } catch (error) { return toolError(error); }
    },
    async sdd_next(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(nextInputSchema, input); if ('ok' in parsed) return parsed;
      try { return { ok: true, data: await createSddService({ root: parsed.root }).getNext({ deliveryId: parsed.deliveryId, capabilities: { mcp: true, ...parsed.capabilities } }) }; } catch (error) { return toolError(error); }
    },
    async sdd_verify(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(verifyInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const data = await createSddService({ root: parsed.root }).verify({ deliveryId: parsed.deliveryId });
        return data.ok ? { ok: true, data } : { ok: false, data, findings: data.findings };
      } catch (error) { return toolError(error); }
    },
    async sdd_inspect(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(inspectInputSchema, input); if ('ok' in parsed) return parsed;
      try { return { ok: true, data: await createSddService({ root: parsed.root }).inspect({ deliveryId: parsed.deliveryId }) }; } catch (error) { return toolError(error); }
    },
    async sdd_doctor(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(doctorInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const data = await createSddService({ root: parsed.root }).doctor({ fix: false });
        return data.ok ? { ok: true, data } : { ok: false, findings: data.findings };
      } catch (error) { return toolError(error); }
    },
    async sdd_template(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(templateInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const service = createSddService({ root: parsed.root });
        const { delivery } = await service.getStatus({ deliveryId: parsed.deliveryId });
        if ((parsed.kind === 'requirement' || parsed.kind === 'design') && parsed.specId) {
          throw new DomainError('UNEXPECTED_SPEC_ID', `${parsed.kind} is a Delivery artifact and cannot have a Spec Pack ID`);
        }
        if ((parsed.kind === 'spec' || parsed.kind === 'plan') && !parsed.specId) {
          throw new DomainError('SPEC_ID_REQUIRED', `${parsed.kind} template requires a Spec Pack ID`);
        }
        const spec = parsed.specId ? delivery.specs.find((candidate) => candidate.id === parsed.specId) : undefined;
        if (parsed.specId && !spec) {
          throw new DomainError('SPEC_NOT_FOUND', `Spec Pack not found: ${parsed.specId}`);
        }
        const [checks, specMarkdown] = (parsed.kind === 'plan' || (parsed.kind === 'check' && spec))
          ? await Promise.all([
              service.getConfig().then((cfg) => cfg.checks).catch((error: unknown) => {
                if (error instanceof DomainError && error.code === 'INVALID_PROJECT_CONFIG' && error.message.includes('ENOENT')) {
                  return undefined;
                }
                throw error;
              }),
              spec ? service.readArtifact({ deliveryId: parsed.deliveryId, specId: spec.id, kind: 'spec' }) : Promise.resolve(undefined),
            ])
          : [undefined, undefined];
        const template = renderArtifactTemplate({ kind: parsed.kind, delivery, spec, specMarkdown, checks });
        return { ok: true, data: { kind: parsed.kind, ...(parsed.specId ? { specId: parsed.specId } : {}), template } };
      } catch (error) { return toolError(error); }
    },
    async sdd_approve(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(approveInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const { root, approvedBy, ...request } = parsed;
        const service = createSddService({ root });
        const preview = await service.previewApproval(request);
        const result = await confirm({
          kind: 'approval', preview, suggestedApprover: approvedBy ?? await gitUserName(root),
        }, root);
        const confirmed = resolveConfirmation(result, approvedBy);
        const outcome = await service.approve({ ...request, ...confirmed, expectedHash: preview.hash });
        return { ok: true, data: { ...outcome, ...confirmed } };
      } catch (error) { return toolError(error); }
    },
    async sdd_submit_artifact(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(submitInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const { root, ...request } = parsed;
        const data = await createSddService({ root }).submitArtifact(request);
        return data.accepted ? { ok: true, data } : { ok: false, data, findings: data.findings };
      } catch (error) { return toolError(error); }
    },
    async sdd_get_context(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(contextInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const service = createSddService({ root: parsed.root });
        return { ok: true, data: await createAgentContextService(service).getContext({ deliveryId: parsed.deliveryId, capabilities: { mcp: true, ...parsed.capabilities } }) };
      } catch (error) { return toolError(error); }
    },
    async sdd_assess_design(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(assessDesignInputSchema, input); if ('ok' in parsed) return parsed;
      try { const { root, ...request } = parsed; return { ok: true, data: await createSddService({ root }).assessDesign(request) }; } catch (error) { return toolError(error); }
    },
    async sdd_decide_design(input: unknown): Promise<ToolResult<unknown>> {
      const parsed = parse(decideDesignInputSchema, input); if ('ok' in parsed) return parsed;
      try {
        const { root, deliveryId, required, reason, approvedBy } = parsed;
        const service = createSddService({ root });
        const { delivery } = await service.getStatus({ deliveryId });
        const result = await confirm({
          kind: 'design-decision', deliveryId, title: delivery.title, suggestedRequired: required,
          suggestedReason: reason, suggestedApprover: approvedBy ?? await gitUserName(root),
        }, root);
        const confirmed = resolveConfirmation(result, approvedBy);
        const decision = result.status === 'confirmed' ? result : { required, reason };
        if (typeof decision.required !== 'boolean' || !decision.reason?.trim()) {
          throw new DomainError('DESIGN_DECISION_INVALID', 'The confirmation form must provide whether Design is required and a reason.');
        }
        const outcome = await service.decideDesign({
          deliveryId, ...confirmed, required: decision.required, reason: decision.reason,
        });
        return { ok: true, data: { ...outcome, ...confirmed, required: decision.required, reason: decision.reason.trim() } };
      } catch (error) { return toolError(error); }
    },
  };
}
