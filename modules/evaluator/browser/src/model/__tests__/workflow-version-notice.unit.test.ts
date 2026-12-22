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
  describe("when the evaluator follows the published version", () => {
    /** @scenario "The editor offers to stay on the published workflow version" */
    it("offers to stay on the published version", () => {
      const notice = workflowVersionNoticeOf({ type: "workflow", publishedWorkflowVersion: v1 });

      expect(notice).toEqual({ kind: "following", published: "1", publishedId: "workflow_1_v1" });
      expect(copyOf(notice)).toEqual({
        pin: "Stay on version 1",
        helper: "Uses the latest published version. Publishing a new version changes it.",
        alert: null,
      });
    });
  });

  describe("when the evaluator is pinned", () => {
    /** @scenario "A pinned evaluator says a newer workflow version is published" */
    it("says a newer version is available and offers to use it", () => {
      const notice = workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v1,
        publishedWorkflowVersion: v2,
      });

      expect(notice).toEqual({
        kind: "pinned",
        pinned: "1",
        published: "2",
        publishedId: "workflow_1_v2",
        update: "newer",
      });
      expect(copyOf(notice)).toEqual({
        pin: "Stay on version 1",
        helper: "Publishing a new version does not change it.",
        alert: {
          title: "A newer workflow version is available",
          description:
            "This evaluator uses workflow version 1. Version 2 is published. Online evaluations keep using version 1 until you update it.",
          action: "Use version 2",
        },
      });
    });

    it("says another version is published when the workflow publishes an older one", () => {
      const notice = workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v2,
        publishedWorkflowVersion: v1,
      });

      expect(notice).toMatchObject({ kind: "pinned", update: "other" });
      expect(copyOf(notice).alert?.title).toBe("The workflow publishes another version");
    });

    it("shows no alert when it stays on the published version", () => {
      const notice = workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v1,
        publishedWorkflowVersion: v1,
      });

      expect(notice).toMatchObject({ kind: "pinned", update: "none" });
      expect(copyOf(notice)).toMatchObject({ pin: "Stay on version 1", alert: null });
    });
  });

  it("says nothing when the workflow publishes nothing and the evaluator follows it", () => {
    expect(
      workflowVersionNoticeOf({
        type: "workflow",
        publishedWorkflowVersion: null,
      }),
    ).toEqual({ kind: "none" });
  });

  describe("when the workflow is unpublished while the evaluator is pinned", () => {
    /** @scenario "A pinned evaluator whose workflow publishes nothing can still drop its pin" */
    it("keeps the pin so it can be dropped, with no update alert", () => {
      const notice = workflowVersionNoticeOf({
        type: "workflow",
        workflowVersion: v1,
        publishedWorkflowVersion: null,
      });

      expect(notice).toEqual({
        kind: "pinned",
        pinned: "1",
        published: null,
        publishedId: null,
        update: "none",
      });
      expect(copyOf(notice)).toEqual({
        pin: "Stay on version 1",
        helper: "Publishing a new version does not change it.",
        alert: null,
      });
    });
  });

  it("says nothing for an evaluator that is not a workflow", () => {
    expect(workflowVersionNoticeOf({ type: "evaluator", publishedWorkflowVersion: v1 })).toEqual({
      kind: "none",
    });
  });
});
