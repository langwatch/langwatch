import { nowEpochMs } from "@langwatch/time";

import { api } from "../../../behavior/gateway-api.ts";
import { usageWindowOf, type UsageRangeId } from "../model/usage-range.ts";
import { useModelsOrganizationId } from "./use-models-organization.ts";

/** What the organization spent on LangWatch's own models over a range of whole UTC days. */
export function useLangWatchModelsUsage({ range }: { range: UsageRangeId }) {
  const organizationId = useModelsOrganizationId();
  const window = usageWindowOf({ range, nowMs: nowEpochMs() });
  return api.gatewayUsage.langwatchModels.useQuery(
    { organizationId: organizationId ?? "", ...window },
    { enabled: organizationId !== void 0, refetchOnWindowFocus: false },
  );
}
