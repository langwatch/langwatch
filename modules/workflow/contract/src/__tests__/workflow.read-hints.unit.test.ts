/**
 * The menu's standalone-workflow read follows workflow creation and archiving through read hints.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
import { describe, expect, it } from "vitest";

import { WORKFLOW_ARCHIVED_EVENT_TYPE, WORKFLOW_CREATED_EVENT_TYPE } from "../studio-events.ts";
import { workflowTrpc } from "../workflow.trpc.ts";

describe("the standalone-workflow read", () => {
  /** @scenario "The standalone-workflow answer goes stale when a workflow is created or archived" */
  it("goes stale per project when a workflow is created or archived", () => {
    expect(workflowTrpc.members.hasStandalone.invalidatedBy).toEqual([
      { event: WORKFLOW_CREATED_EVENT_TYPE, scope: "projectId" },
      { event: WORKFLOW_ARCHIVED_EVENT_TYPE, scope: "projectId" },
    ]);
  });
});
