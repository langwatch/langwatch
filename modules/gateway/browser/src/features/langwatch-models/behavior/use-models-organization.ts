import { useGatewayHost } from "../../../model/gateway-host.ts";

/** The organization the Models pages read, or none while the scope has not settled. */
export function useModelsOrganizationId(): string | undefined {
  return useGatewayHost().organization()?.id;
}
