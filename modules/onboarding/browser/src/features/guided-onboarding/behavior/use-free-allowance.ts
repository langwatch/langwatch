/**
 * What is left of the organization's free allowance, or null while unknown, failed, or when no
 * allowance bounds the organization (a paid plan, no billing).
 */
import { instantEvalClient, type InstantEvalOutputs } from "@langwatch/instant-eval-client";

type FreeAllowance = InstantEvalOutputs["instantEval"]["freeAllowance"]["allowance"];

export function useFreeAllowance({ organizationId }: { organizationId: string }): FreeAllowance {
  const { data } = instantEvalClient.instantEval.freeAllowance.useQuery(
    { organizationId },
    { refetchOnWindowFocus: false, retry: false },
  );
  return data?.allowance ?? null;
}
