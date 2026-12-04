/**
 * The saved scenario library address, sent on to the scenarios of Agent Testing.
 */

import { useAgentTestingRedirect } from "../../../behavior/suites/use-agent-testing-redirect.ts";

function ScenarioLibraryPage() {
  useAgentTestingRedirect({ segments: ["scenarios"] });

  return null;
}

/**
 * The guard is the ROUTE's, and it did not travel.
 */
export default ScenarioLibraryPage;
