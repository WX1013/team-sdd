import { buildAgentContext, type AgentContext } from '../runtime/agent-context.js';
import { defaultProjectConfig } from '../config/project-config.js';
import { DomainError } from '../domain/errors.js';
import type { AgentCapabilities } from '../runtime/capabilities.js';
import type { DeliveryId } from '../domain/types.js';
import type { SddService } from './service.js';

export type AgentContextService = {
  getContext(input: { deliveryId?: DeliveryId; capabilities?: Partial<AgentCapabilities> }): Promise<AgentContext>;
};

export function createAgentContextService(service: SddService): AgentContextService {
  return {
    async getContext(input): Promise<AgentContext> {
      const { delivery } = await service.getStatus({ deliveryId: input.deliveryId });
      const [next, config] = await Promise.all([
        service.getNext({ deliveryId: delivery.id, capabilities: input.capabilities }),
        service.getConfig().catch((error: unknown) => {
          if (error instanceof DomainError && error.code === 'INVALID_PROJECT_CONFIG' && error.message.includes('ENOENT')) {
            return defaultProjectConfig;
          }
          throw error;
        }),
      ]);
      const activeSpec = delivery.specs.find((spec) => spec.state !== 'DONE');
      const specMarkdown = activeSpec
        ? await service.readArtifact({ deliveryId: delivery.id, specId: activeSpec.id, kind: 'spec' })
        : undefined;
      return buildAgentContext({
        delivery,
        activity: next.activity,
        artifacts: next.requiredArtifacts,
        blockers: next.blockers,
        capabilities: input.capabilities,
        projectExecution: config.execution,
        projectChecks: config.checks,
        specMarkdown,
        logicalSkillOverrides: config.logicalSkills,
      });
    },
  };
}
