/**
 * @see modules/evaluator/specs/evaluator-workflow-version.feature
 */
import { describe, expect, it } from "vitest";

import {
  type WorkflowVersionNotice,
  workflowVersionNoticeCopy,
  workflowVersionNoticeOf,
} from "../workflow-version-notice.ts";

const v1 = { id: "workflow_1_v1", version: "1" };
const v2 = { id: "workflow_1_v2", version: "2" };

function copyOf(notice: WorkflowVersionNotice) {
  if (notice.kind === "none") throw new Error("expected a notice");
  return workflowVersionNoticeCopy(notice);
}

describe("the workflow version notice", () => {
  /** @scenario "The evaluator says a newer workflow version is published" */
  it("says a newer version is available and offers to use it", () => {
    const notice = workflowVersionNoticeOf({
      type: "workflow",
      workflowVersion: v1,
      publishedWorkflowVersion: v2,
    });

    expect(notice).toEqual({
      kind: "newer",
      runs: "1",
      published: "2",
      publishedId: "workflow_1_v2",
    });
    expect(copyOf(notice)).toMatchObject({
      title: "A newer workflow version is available",
      action: "Use version 2",
    });
  });

  /** @scenario "An evaluator that records no workflow version offers to pin the published one" */
  it("offers to pin the published version when the evaluator records none", () => {
    const notice = workflowVersionNoticeOf({
      type: "workflow",
      publishedWorkflowVersion: v1,
    });

    expect(notice).toEqual({
      kind: "unpinned",
      published: "1",
      publishedId: "workflow_1_v1",
    });
    expect(copyOf(notice).action).toBe("Pin version 1");
  });

  it("says another version is published when the workflow publishes an older one", () => {
    const notice = workflowVersionNoticeOf({
      type: "workflow",
      workflowVersion: v2,
      publishedWorkflowVersion: v1,
    });

    expect(notice).toEqual({
      kind: "other",
      runs: "2",
      published: "1",
      publishedId: "workflow_1_v1",
    });
    expect(copyOf(notice).title).toBe("The workflow publishes another version");
  });

  it("says nothing when the evaluator runs the published version", () => {
    expect(
      workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v1,
        publishedWorkflowVersion: v1,
      }),
    ).toEqual({ kind: "none" });
  });

  it("says nothing when the workflow publishes nothing", () => {
    expect(
      workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v1,
        publishedWorkflowVersion: null,
      }),
    ).toEqual({ kind: "none" });
  });

  it("says nothing for an evaluator that is not a workflow", () => {
    expect(workflowVersionNoticeOf({ type: "evaluator", publishedWorkflowVersion: v1 })).toEqual({
      kind: "none",
    });
  });
});
