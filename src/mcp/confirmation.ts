import type { DeliveryId } from '../domain/types.js';
import type { ApprovalPreview } from '../workflow/service.js';

export type HumanConfirmationRequest =
  | { kind: 'approval'; preview: ApprovalPreview; suggestedApprover?: string }
  | { kind: 'design-decision'; deliveryId: DeliveryId; title: string; suggestedRequired?: boolean; suggestedReason?: string; suggestedApprover?: string };

export type HumanConfirmationResult =
  | { status: 'confirmed'; confirmation: 'elicitation'; approvedBy: string; required?: boolean; reason?: string }
  | { status: 'declined' | 'cancelled' }
  | { status: 'host-permission' }
  | { status: 'unsupported' };

export type HumanConfirmer = (request: HumanConfirmationRequest, root: string) => Promise<HumanConfirmationResult>;
