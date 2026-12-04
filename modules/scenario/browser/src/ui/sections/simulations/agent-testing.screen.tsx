/**
 * Catch-all route for the Agent Testing page, behind the grant.
 * @see specs/features/agent-testing/page-structure.feature
 */

import { LoadingScreen } from "@langwatch/design-system/loading-screen";

import {
  AGENT_TESTING_PERMISSION,
  useAgentTestingGate,
} from "../../../behavior/agent-testing/use-agent-testing-gate.ts";
import { PermissionRequiredNotice } from "../../elements/agent-testing/agent-testing-gate-notices.tsx";
import { AgentTestingPage } from "../agent-testing/agent-testing-page.tsx";

function AgentTestingRoutePage() {
  switch (useAgentTestingGate()) {
    case "deciding":
      return <LoadingScreen />;
    case "refused":
      return <PermissionRequiredNotice permission={AGENT_TESTING_PERMISSION} />;
    case "open":
      return <AgentTestingPage />;
  }
}

export default AgentTestingRoutePage;
