import { useGatewayHost } from "../../../model/gateway-host.ts";

/**
 * The organization the Models pages read, or none while the scope has not settled. An address with
 * `?org=` is not settled: the shell still has to select that organization and drop the parameter
 * (specs/ai-gateway/governance/org-query-param-switch.feature), and until then the scope names the
 * one left behind, whose money must not be shown.
 */
export function useModelsOrganizationId(): string | undefined {
  const host = useGatewayHost();
  return host.route().query.org ? void 0 : host.organization()?.id;
}
