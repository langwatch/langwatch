import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import { useGatewayHost } from "../../../model/gateway-host.ts";
import { useModelsOrganizationId } from "./use-models-organization.ts";

/** Whether the quickstart may be shown: not answered yet, no, or yes with where to call. */
export type ModelsApiAvailability =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "not-enabled" }>
  | Readonly<{ state: "not-on-cloud" }>
  | Readonly<{ state: "available"; gatewayBaseUrl: string }>;

/** The models API is on for the organization, and this is LangWatch cloud, where the gateway is. */
export function useModelsApiAvailability(): ModelsApiAvailability {
  const { isSaas, gatewayBaseUrl } = useGatewayHost().deployment();
  const organizationId = useModelsOrganizationId();
  const flag = useUiFlags().flag(FrontendFlags.release_langwatch_models_api);
  if (!isSaas) return { state: "not-on-cloud" };
  if (organizationId === void 0 || flag === void 0) return { state: "loading" };
  if (!flag || gatewayBaseUrl === void 0) return { state: "not-enabled" };
  return { state: "available", gatewayBaseUrl };
}
