/** Spec: modules/ops/specs/model-shutdown-mail.feature */
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  mailWorld,
  monitorOn,
  projectOf,
  STOPPING_MODEL,
  usesOver,
} from "./model-shutdown-mail.fixture.ts";

describe("given an email that names what is on a model that shuts down", () => {
  describe("when a project has more names than a line shows", () => {
    /** @scenario "The names a line leaves out can be found in the list it links to" */
    it("shows five and links the count of the rest to the list", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          Array.from({ length: 7 }, (_, index) =>
            monitorOn({ monitorId: `monitor_${index}`, name: `Check ${index}` }),
          ),
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ peers: { monitors } }) });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toContain("Check 4");
      expect(sent[0]?.html).not.toContain("Check 5");
      expect(sent[0]?.html).toMatch(
        /and <a [^>]*href="https:\/\/app\.acme\.test\/support-agent\/online-evaluations"[^>]*>2 more</,
      );
    });
  });

  describe("when an online evaluation has no name", () => {
    /** @scenario "Something saved without a name is still listed" */
    it("lists it as unnamed, with its link", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () => [monitorOn({ name: "" })],
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ peers: { monitors } }) });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toMatch(/drawer\.monitorId=monitor_relevancy"[^>]*>Unnamed</);
    });
  });

  describe("when more projects use the model than the email details", () => {
    const projects = Array.from({ length: 23 }, (_, index) => {
      const number = String(index + 1).padStart(2, "0");
      return projectOf({
        id: `project_${number}`,
        name: `Agent ${number}`,
        slug: `agent-${number}`,
      });
    });

    /** @scenario "Every project that uses the model is named" */
    it("says to publish again when only one of the others has a workflow", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          projects
            .slice(0, 22)
            .map(({ id }) => monitorOn({ monitorId: `monitor_${id}`, projectId: id })),
      });
      const workflow = {
        model: STOPPING_MODEL,
        workflowId: "workflow_1",
        name: "Refund check",
        isPinned: false,
      };
      const workflows = createApiFixture<WorkflowApi>({
        findOnModels: async () => [{ ...workflow, projectId: "project_23" }],
      });
      const { sent, runOn } = mailWorld({
        uses: usesOver({ projects, peers: { monitors, workflows } }),
      });

      await runOn("2026-12-31");

      expect(sent[0]?.html).toContain("Publish a workflow again after you change it.");
    });

    /** @scenario "Every project that uses the model is named" */
    it("names the others too, each with a link", async () => {
      const monitors = createApiFixture<MonitorApi>({
        findEnabledOnModels: async () =>
          projects.map(({ id }) => monitorOn({ monitorId: `monitor_${id}`, projectId: id })),
      });
      const { sent, runOn } = mailWorld({ uses: usesOver({ projects, peers: { monitors } }) });

      await runOn("2026-12-31");

      const html = sent[0]?.html ?? "";
      expect(projects.filter(({ name }) => !html.includes(name))).toEqual([]);
      expect(html).toContain("agent-20/online-evaluations");
      expect(html).not.toContain("agent-21/online-evaluations");
      for (const number of ["21", "22", "23"]) {
        expect(html).toContain(`href="https://app.acme.test/agent-${number}"`);
      }
    });
  });
});
