/**
 * A committed workflow or agent fact reaches the menu's standalone-workflow read as a refresh
 * for the fact's project, through the framework's read-hint path.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
import { AGENT_ARCHIVED_EVENT_TYPE, AGENT_CHANGED_EVENT_TYPE } from "@langwatch/agent-contract";
import { publishReadHints, READ_HINT_BROADCAST_CHANNEL } from "@langwatch/eventing/server";
import { readHintsOf } from "@langwatch/process";
import {
  WORKFLOW_ARCHIVED_EVENT_TYPE,
  WORKFLOW_CHANGED_EVENT_TYPE,
  WORKFLOW_CREATED_EVENT_TYPE,
  workflowTrpc,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

const READ = "workflow.hasStandalone";

/** The reads a committed fact of one project refreshes, as the framework publishes them. */
async function refreshedBy({ eventType, projectId }: { eventType: string; projectId: string }) {
  const published: { tenantId: string; path: string }[] = [];
  await publishReadHints({
    targets: readHintsOf({ contracts: [workflowTrpc] }).get(eventType) ?? [],
    data: { projectId, workflowId: "workflow_1", agentId: "agent_1" },
    tenantId: projectId,
    publish: async (channel, message) => {
      expect(channel).toBe(READ_HINT_BROADCAST_CHANNEL);
      const sent = JSON.parse(message) as { tenantId: string; event: string };
      const { path } = JSON.parse(sent.event) as { path: string };
      published.push({ tenantId: sent.tenantId, path });
    },
  });
  return published.filter(({ path }) => path === READ);
}

describe("the standalone-workflow read", () => {
  describe("when a fact that can change its answer is committed", () => {
    /** @scenario "The standalone-workflow answer goes stale on every write that can change it" */
    it.each([
      WORKFLOW_CREATED_EVENT_TYPE,
      WORKFLOW_ARCHIVED_EVENT_TYPE,
      WORKFLOW_CHANGED_EVENT_TYPE,
      AGENT_CHANGED_EVENT_TYPE,
      AGENT_ARCHIVED_EVENT_TYPE,
    ])("%s refreshes it for that project only", async (eventType) => {
      expect(await refreshedBy({ eventType, projectId: "project_1" })).toEqual([
        { tenantId: "project_1", path: READ },
      ]);
      expect(await refreshedBy({ eventType, projectId: "project_2" })).toEqual([
        { tenantId: "project_2", path: READ },
      ]);
    });
  });

  describe("when a version is saved", () => {
    /** @scenario "The standalone-workflow answer goes stale on every write that can change it" */
    it("leaves it alone, since a new version changes no workflow's standing", async () => {
      expect(
        await refreshedBy({ eventType: "lw.workflow.version_saved", projectId: "project_1" }),
      ).toEqual([]);
    });
  });
});
