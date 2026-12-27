/** One evaluation result as it is when a person opens it, with their own correction (ADR-283). */
import { nowInstant } from "@langwatch/time";
import { useState } from "react";

import { monitorApi } from "./monitor-api.ts";

export function useResultToReview(input: { projectId: string; evaluationId: string }) {
  const [openedAt] = useState(() => nowInstant().epochMilliseconds);
  const query = monitorApi.evaluationReviews.getResult.useQuery(input, {
    refetchOnMount: "always",
  });
  return {
    query,
    /** The result as read since it was opened: an answer kept from before can lack a newer note. */
    result: query.dataUpdatedAt > openedAt ? query.data : undefined,
  };
}
