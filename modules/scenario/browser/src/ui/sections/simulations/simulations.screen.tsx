/**
 * Catch-all route for the saved simulations addresses: each is sent on to Agent Testing.
 */

import { useRouter } from "@langwatch/browser-host/use-router";

import { useAgentTestingRedirect } from "../../../behavior/suites/use-agent-testing-redirect.ts";

function SimulationsRoutePage() {
  const router = useRouter();
  // The catch-all segment, read off the route parameters. `/:project/simulations/*`
  // is one page serving every saved address, and the splat is how it knows which.
  const pathSegments = (router.params["*"] ?? "").split("/").filter(Boolean);

  useAgentTestingRedirect({ segments: pathSegments });

  return null;
}

/**
 * The guard is the ROUTE's, and it did not travel.
 */
export default SimulationsRoutePage;
