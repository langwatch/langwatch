import { api } from "../../../behavior/gateway-api.ts";
import { useModelsOrganizationId } from "./use-models-organization.ts";

/** What is left of the organization's free allowance for evals; null allowance means none. */
export function useFreeAllowance() {
  const organizationId = useModelsOrganizationId();
  return api.instantEval.freeAllowance.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: organizationId !== void 0, refetchOnWindowFocus: false },
  );
}
