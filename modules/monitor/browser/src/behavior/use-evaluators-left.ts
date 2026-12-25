/**
 * How many evaluators the plan still allows, for a new evaluation, which creates one on Save;
 * null on a plan that sets no cap and until it is known.
 * @see specs/licensing/cloud-free-creation-caps.feature
 */
import { monitorApi } from "./monitor-api.ts";

export type EvaluatorsLeft = Readonly<{ left: number; max: number }>;

/** Reads the count again after an evaluator is created: every project shares the organization's. */
export function refreshEvaluatorsLeft({
  allowance,
}: {
  allowance: {
    invalidate: (input: undefined, filters: { refetchType: "all" }) => Promise<void>;
  };
}): void {
  void allowance.invalidate(undefined, { refetchType: "all" }).catch(() => undefined);
}

export function useEvaluatorsLeft({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): EvaluatorsLeft | null {
  const allowance = monitorApi.evaluators.getCreationAllowance.useQuery({ projectId }, { enabled });
  if (!enabled || !allowance.data?.capped) return null;
  const { used, max } = allowance.data;
  return { left: Math.max(0, max - used), max };
}
