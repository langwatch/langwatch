/**
 * What is left of the organization's free allowance for evals inside LangWatch, or null while
 * unknown, failed, or when no allowance bounds the organization (a paid plan, no billing).
 */
import { onboardingApi } from "../../../behavior/onboarding-api.ts";

export interface FreeEvalsAllowance {
  budgetUsd: number;
  remainingUsd: number;
}

export function useFreeEvalsAllowance({
  organizationId,
  enabled,
}: {
  organizationId: string;
  enabled: boolean;
}): FreeEvalsAllowance | null {
  const { data } = onboardingApi.instantEval.freeAllowance.useQuery(
    { organizationId },
    { enabled, refetchOnWindowFocus: false, retry: false },
  );
  return data?.allowance ?? null;
}
