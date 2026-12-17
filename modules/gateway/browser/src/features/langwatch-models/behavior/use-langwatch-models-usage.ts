import { api } from "../../../behavior/gateway-api.ts";
import type { UsageWindow } from "../model/usage-range.ts";
import { useModelsOrganizationId } from "./use-models-organization.ts";

/**
 * What the organization spent on LangWatch's own models over a window of whole UTC days. The
 * caller fixes the window, so a page reads the clock once.
 */
export function useLangWatchModelsUsage({ window }: { window: UsageWindow }) {
  const organizationId = useModelsOrganizationId();
  return api.gatewayUsage.langwatchModels.useQuery(
    { organizationId: organizationId ?? "", ...window },
    { enabled: organizationId !== void 0, refetchOnWindowFocus: false },
  );
}
