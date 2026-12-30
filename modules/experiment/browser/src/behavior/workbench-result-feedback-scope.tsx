import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import type { ReactNode } from "react";

import { useEvaluationsV3Store } from "./experiments-v3/use-evaluations-v3-store.ts";
import { ResultFeedbackScope } from "./result-feedback-scope.tsx";

/** The verdicts of the run the workbench's board shows. */
export function WorkbenchResultFeedbackScope({ children }: { children: ReactNode }) {
  const { project } = useOrganizationTeamProject();
  const experimentId = useEvaluationsV3Store((state) => state.experimentId);
  const runId = useEvaluationsV3Store((state) => state.results.runId);
  return (
    <ResultFeedbackScope
      projectId={project?.id}
      experimentId={experimentId}
      runId={runId}
      storedOnly={false}
    >
      {children}
    </ResultFeedbackScope>
  );
}
