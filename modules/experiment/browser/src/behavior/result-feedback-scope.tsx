import type { ReactNode } from "react";

import { ResultFeedbackProvider } from "./result-feedback-context.ts";
import { useResultFeedback } from "./use-result-feedback.ts";

/**
 * Gives the cells inside it one run's verdicts and the writes that change them. The workbench
 * keeps a verdict listed while a rerun saves; the results page shows it once the run stored it.
 */
export function ResultFeedbackScope({
  projectId,
  experimentId,
  runId,
  storedOnly,
  children,
}: {
  projectId: string | undefined;
  experimentId: string | undefined;
  runId: string | undefined;
  storedOnly: boolean;
  children: ReactNode;
}) {
  const feedback = useResultFeedback({ projectId, experimentId, runId, storedOnly });
  return <ResultFeedbackProvider value={feedback}>{children}</ResultFeedbackProvider>;
}
