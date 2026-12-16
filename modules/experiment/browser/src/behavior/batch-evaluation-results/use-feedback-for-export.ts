/**
 * A run's verdicts read at the moment of an export, so the CSV holds what people said even when
 * the table has not loaded them. A failed read exports without the rating columns and says so.
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { showErrorToast } from "@langwatch/browser-host/errors";

import { type FeedbackIndex, indexFeedback } from "../../model/result-feedback.ts";
import { experimentApi } from "../experiment-api.ts";

export type ReadFeedbackForExport = (input: {
  experimentId: string;
  runId: string;
}) => Promise<{ index: FeedbackIndex; isTruncated: boolean } | undefined>;

export function useFeedbackForExport({
  projectId,
}: {
  projectId: string | undefined;
}): ReadFeedbackForExport {
  const list = experimentApi.useUtils().experiments.listResultFeedback;
  return async ({ experimentId, runId }) => {
    if (!projectId) return undefined;
    try {
      const { entries, isTruncated } = await list.fetch(
        { projectId, experimentId, runId },
        { staleTime: 0 },
      );
      return { index: indexFeedback({ entries, storedOnly: true }), isTruncated };
    } catch (error) {
      showErrorToast({ error, fallbackTitle: "The export was made without the ratings" });
      return undefined;
    }
  };
}
