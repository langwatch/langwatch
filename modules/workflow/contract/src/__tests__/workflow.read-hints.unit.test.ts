/**
 * The menu's standalone-workflow read names every fact that can change its answer.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
import { AGENT_ARCHIVED_EVENT_TYPE, AGENT_CHANGED_EVENT_TYPE } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import {
  WORKFLOW_ARCHIVED_EVENT_TYPE,
  WORKFLOW_CHANGED_EVENT_TYPE,
  WORKFLOW_CREATED_EVENT_TYPE,
} from "../studio-events.ts";
import { workflowTrpc } from "../workflow.trpc.ts";

describe("the standalone-workflow read", () => {
  /** @scenario "The standalone-workflow answer goes stale on every write that can change it" */
  it("goes stale per project on a workflow or agent write that can change the answer", () => {
    expect(workflowTrpc.members.hasStandalone.invalidatedBy).toEqual([
      { event: WORKFLOW_CREATED_EVENT_TYPE, scope: "projectId" },
      { event: WORKFLOW_ARCHIVED_EVENT_TYPE, scope: "projectId" },
      { event: WORKFLOW_CHANGED_EVENT_TYPE, scope: "projectId" },
      { event: AGENT_CHANGED_EVENT_TYPE, scope: "projectId" },
      { event: AGENT_ARCHIVED_EVENT_TYPE, scope: "projectId" },
    ]);
  });
});
