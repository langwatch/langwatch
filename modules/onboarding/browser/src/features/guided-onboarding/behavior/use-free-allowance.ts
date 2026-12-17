/**
 * What is left of the organization's free allowance, or null while unknown, failed, or when no
 * allowance bounds the organization (a paid plan, no billing). `isPending` is true only until the
 * first answer, so a caller can hold the line's place while it waits.
 */
import { instantEvalClient, type InstantEvalOutputs } from "@langwatch/instant-eval-client";

type FreeAllowance = InstantEvalOutputs["instantEval"]["freeAllowance"]["allowance"];

export function useFreeAllowance({ organizationId }: { organizationId: string }): {
  allowance: FreeAllowance;
  isPending: boolean;
} {
  const { data, isPending } = instantEvalClient.instantEval.freeAllowance.useQuery(
    { organizationId },
    { refetchOnWindowFocus: false, retry: false },
  );
  return { allowance: data?.allowance ?? null, isPending: isPending === true };
}
