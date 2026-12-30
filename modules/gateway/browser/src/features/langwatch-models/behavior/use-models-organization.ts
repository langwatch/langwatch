import { useGatewayHost } from "../../../model/gateway-host.ts";

/**
 * The organization the Models pages read, or none while the scope has not settled. With `?org=` in
 * the address the shell has yet to select that one, and the scope still names the one left behind,
 * whose money must not be shown (specs/ai-gateway/governance/org-query-param-switch.feature).
 */
export function useModelsOrganizationId(): string | undefined {
  const host = useGatewayHost();
  return host.route().query.org ? void 0 : host.organization()?.id;
}
