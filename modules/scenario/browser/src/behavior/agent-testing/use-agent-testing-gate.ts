import { useScenarioHost } from "../../model/scenario-host.ts";

export const AGENT_TESTING_PERMISSION = "scenarios:view";

/** The route's guard: the grant decides whether the page opens (page-structure.feature). */
export function useAgentTestingGate(): "deciding" | "refused" | "open" {
  const host = useScenarioHost();
  if (host.isLoading()) return "deciding";
  if (!host.hasPermission(AGENT_TESTING_PERMISSION)) return "refused";
  return "open";
}
