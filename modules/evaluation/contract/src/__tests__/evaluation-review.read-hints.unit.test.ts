/**
 * The Review tab follows a correction changed among a trace's annotations through a read hint.
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { describe, expect, it } from "vitest";

import { evaluationReviewTrpc } from "../evaluation-review.trpc.ts";

describe("given a person reading the Review tab", () => {
  /** @scenario "The Review tab is read again when a correction changes elsewhere" */
  it("reads the reviews again when an annotation is changed or deleted", () => {
    expect(evaluationReviewTrpc.members.getReviews.invalidatedBy).toEqual([
      { event: "lw.annotation.updated", scope: "projectId" },
      { event: "lw.annotation.deleted", scope: "projectId" },
    ]);
  });
});
