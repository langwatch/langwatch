/**
 * The Review tab and the editor follow a correction changed elsewhere through read hints.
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

describe("given a person picking examples from corrections in the editor", () => {
  /** @scenario "The corrections to pick examples from follow a correction changed elsewhere" */
  it("reads the corrections again when one is made, changed or deleted", () => {
    expect(evaluationReviewTrpc.members.getCorrections.invalidatedBy).toEqual([
      { event: "lw.annotation.created", scope: "projectId" },
      { event: "lw.annotation.updated", scope: "projectId" },
      { event: "lw.annotation.deleted", scope: "projectId" },
    ]);
  });
});
