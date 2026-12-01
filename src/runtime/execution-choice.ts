import type { DeliveryExecution, ExecutionDelegation, ExecutionMethod } from '../domain/types.js';

export type ProjectExecutionDefault = {
  method: ExecutionMethod;
  delegation: ExecutionDelegation;
};

export type ExecutionChoiceSource = 'delivery' | 'project';

export type ResolvedExecutionChoice = {
  method: ExecutionMethod;
  delegation: ExecutionDelegation;
  source: ExecutionChoiceSource;
};

/**
 * A Delivery records its execution choice once; until then the project configuration provides
 * the default. Core never derives the choice from task complexity and never treats a default as
 * a human decision.
 */
export function resolveExecutionChoice(input: {
  delivery?: DeliveryExecution;
  project: ProjectExecutionDefault;
}): ResolvedExecutionChoice {
  const method = input.delivery?.method ?? input.project.method;
  const delegation = input.delivery?.delegation ?? input.project.delegation;
  return {
    method,
    delegation,
    source: input.delivery ? 'delivery' : 'project',
  };
}

export const executionSelectionInstructions = (mcp: boolean): readonly string[] => [
  '项目执行默认值只是建议，不是开发者已确认的选择。进入执行前，说明 method=superpowers/native 与实现 delegation=inline/subagent/auto 两轴的推荐和理由，取得开发者明确选择后再保存一次。',
  mcp ? '调用 sdd_select_execution 保存选择。' : '用 `npx sdd execution select <Delivery ID> --method <方法> --delegation <委派方式> --by <确认人>` 保存选择。',
  '与方法选择一并说明预计实现派发次数、审查派发次数和最大并发，供开发者确认执行安排；无法估计时明确说明，不把未知编成精确预算。Core 不强制宿主预算。',
  '选择适用于本 Delivery 的 PLAN/CODE/CHECK，不逐 Spec 反复询问；不要把任务复杂度猜测或项目默认值自动写成人工决定。',
];
