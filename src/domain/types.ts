export type DeliveryId = `DLV-${string}`;
export type SpecId = `SP-${string}`;

export type DeliveryType = 'APPLICATION_INIT' | 'FEATURE_CHANGE';
export const designImpacts = [
  'architecture_change', 'database_schema_change', 'public_api_change', 'external_integration_change',
  'security_change', 'permission_change', 'deployment_change', 'cross_module_change', 'data_migration',
] as const;
export type DesignImpact = (typeof designImpacts)[number];
export type DesignRecommendation = 'RECOMMENDED' | 'NOT_RECOMMENDED';
export type DesignDecision = {
  required: boolean;
  reason: string;
  recommendation: DesignRecommendation;
  impacts: readonly DesignImpact[];
};
export const executionMethods = ['superpowers', 'native'] as const;
export type ExecutionMethod = (typeof executionMethods)[number];
export const executionDelegations = ['auto', 'inline', 'subagent'] as const;
export type ExecutionDelegation = (typeof executionDelegations)[number];
export type DeliveryExecution = {
  method: ExecutionMethod;
  delegation: ExecutionDelegation;
  selectedBy: string;
  selectedAt: string;
  reason?: string;
};
export type DeliveryState =
  | 'REQUIREMENT'
  | 'DESIGN'
  | 'SPEC'
  | 'EXECUTION'
  | 'CHECK'
  | 'DONE';
export type SpecState = 'READY' | 'PLAN' | 'CODE' | 'CHECK' | 'DONE';

export type ApprovalArtifact = 'requirement' | 'design' | 'spec';

export const approvalConfirmations = ['elicitation', 'cli-tty', 'host-permission', 'cli-non-tty'] as const;
export type ApprovalConfirmation = (typeof approvalConfirmations)[number];
export const confirmationStrengths = ['weak', 'medium', 'strong'] as const;
export type ConfirmationStrength = (typeof confirmationStrengths)[number];

export function confirmationStrength(value: ApprovalConfirmation): ConfirmationStrength {
  const strengths = {
    elicitation: 'strong',
    'cli-tty': 'strong',
    'host-permission': 'medium',
    'cli-non-tty': 'weak',
  } as const satisfies Record<ApprovalConfirmation, ConfirmationStrength>;
  return strengths[value];
}

export function meetsMinimumConfirmation(value: ApprovalConfirmation, minimum: ConfirmationStrength): boolean {
  return confirmationStrengths.indexOf(confirmationStrength(value)) >= confirmationStrengths.indexOf(minimum);
}

export type Approval = {
  artifact: ApprovalArtifact;
  hash: `sha256:${string}`;
  actorType: 'human';
  approvedBy: string;
  approvedAt: string;
  confirmation?: ApprovalConfirmation;
};

export type SpecSummary = {
  id: SpecId;
  title: string;
  state: SpecState;
  dependencies: SpecId[];
  acceptanceCriteria: string[];
  /** Hash of the accepted review report; absent on historical completed Specs, whose review is unknown. */
  reviewCheckHash?: `sha256:${string}`;
};

export type DeliveryMetadata = {
  id: DeliveryId;
  title: string;
  type: DeliveryType;
  state: DeliveryState;
  design?: { required: boolean; reason: string; confirmation?: ApprovalConfirmation; approvedBy?: string };
  execution?: DeliveryExecution;
  approvals: Partial<Record<ApprovalArtifact, Approval>>;
  specs: SpecSummary[];
};

export type WorkflowEvent = {
  type: string;
  deliveryId: DeliveryId;
  occurredAt: string;
  previousState?: DeliveryState | SpecState;
  nextState?: DeliveryState | SpecState;
  metadata?: Record<string, unknown>;
};

export function parseDeliveryId(input: string): DeliveryId {
  if (!/^DLV-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(input)) {
    throw new Error(`Invalid Delivery ID: ${input}`);
  }

  return input as DeliveryId;
}

export function parseSpecId(input: string): SpecId {
  if (!/^SP-[A-Za-z0-9][A-Za-z0-9_-]*$/.test(input)) {
    throw new Error(`Invalid Spec Pack ID: ${input}`);
  }

  return input as SpecId;
}
