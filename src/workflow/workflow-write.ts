import { sha256 } from '../artifacts/artifact-store.js';
import type { Approval, ApprovalArtifact, DeliveryMetadata, SpecSummary, WorkflowEvent } from '../domain/types.js';

function fingerprint(delivery: DeliveryMetadata): string {
  return sha256(JSON.stringify(delivery, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  }));
}

export function markWorkflowWrite(before: DeliveryMetadata, after: DeliveryMetadata, batch: WorkflowEvent[]): WorkflowEvent[] {
  const last = batch[batch.length - 1]!;
  const from = fingerprint(before);
  const to = fingerprint(after);
  if (from === to) return batch;
  return [...batch.slice(0, -1), { ...last, metadata: { ...last.metadata, workflowWrite: { from, to, count: batch.length } } }];
}

/** A recovery candidate must match both fingerprints for the most recent Core operation. */
export function recoverWorkflowWrite(delivery: DeliveryMetadata, history: readonly WorkflowEvent[]) {
  const marker = history.at(-1)?.metadata?.workflowWrite as { from?: unknown; to?: unknown; count?: unknown } | undefined;
  if (!marker || marker.from !== fingerprint(delivery) || typeof marker.count !== 'number'
    || !Number.isInteger(marker.count) || marker.count < 1 || marker.count > 5 || marker.count >= history.length) return undefined;
  const batch = history.slice(-marker.count);
  const updated = structuredClone(delivery);
  for (const event of batch) {
    const fields = event.metadata ?? {};
    if (event.deliveryId !== delivery.id) return undefined;
    switch (event.type) {
      case 'delivery.transitioned':
        if (updated.state !== event.previousState) return undefined;
        updated.state = event.nextState as DeliveryMetadata['state'];
        break;
      case 'design.decided':
        updated.design = {
          required: fields.required as boolean,
          reason: fields.reason as string,
          approvedBy: fields.approvedBy as string,
          confirmation: fields.confirmation as Approval['confirmation'],
        };
        break;
      case 'execution.selected':
        updated.execution = {
          method: fields.method, delegation: fields.delegation, selectedBy: fields.selectedBy,
          selectedAt: fields.selectedAt, reason: fields.reason,
        } as DeliveryMetadata['execution'];
        break;
      case 'requirement.approved':
      case 'design.approved':
      case 'spec.approved': {
        const artifact = event.type.split('.')[0] as ApprovalArtifact;
        updated.approvals[artifact] = {
          artifact, actorType: 'human', approvedBy: fields.approvedBy as string,
          hash: fields.hash as Approval['hash'], approvedAt: event.occurredAt,
          confirmation: fields.confirmation as Approval['confirmation'],
        };
        break;
      }
      case 'spec.created':
      case 'spec.updated': {
        const spec = fields.spec as SpecSummary | undefined;
        if (!spec || spec.id !== fields.specId) return undefined;
        if (event.type === 'spec.created') updated.specs.push(spec);
        else updated.specs = updated.specs.map((candidate) => candidate.id === spec.id ? spec : candidate);
        break;
      }
      case 'spec.removed':
        updated.specs = updated.specs.filter((spec) => spec.id !== fields.specId);
        break;
      case 'spec.reviewed':
      case 'spec.transitioned': {
        const spec = updated.specs.find((candidate) => candidate.id === fields.specId);
        if (!spec) return undefined;
        if (event.type === 'spec.reviewed') spec.reviewCheckHash = fields.hash as SpecSummary['reviewCheckHash'];
        else {
          if (spec.state !== fields.previousState) return undefined;
          spec.state = fields.nextState as SpecSummary['state'];
        }
        break;
      }
      case 'artifact.submitted':
      case 'delivery.completed':
        break;
      default:
        return undefined;
    }
  }
  return marker.to === fingerprint(updated) && marker.from !== marker.to ? { updated, batch } : undefined;
}
