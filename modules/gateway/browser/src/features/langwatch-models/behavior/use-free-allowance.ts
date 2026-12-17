import { instantEvalClient } from "@langwatch/instant-eval-client";

import { useModelsOrganizationId } from "./use-models-organization.ts";

/** What is left of the organization's free allowance; null allowance means none. */
export function useFreeAllowance() {
  const organizationId = useModelsOrganizationId();
  return instantEvalClient.instantEval.freeAllowance.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: organizationId !== void 0, refetchOnWindowFocus: false },
  );
}
