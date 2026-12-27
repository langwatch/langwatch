import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TopicApi } from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { StaffAccessModelShutdownProjectsService } from "../staff-access-model-shutdown-projects.service.ts";

const PROJECT_IDS = Array.from({ length: 20 }, (_, index) => `project_${index}`);

describe("how many organizations models.shutdown_projects reads at once", () => {
  /** @scenario "models.shutdown_projects reads at most eight organizations at once when reads fail" */
  it("keeps an organization's slot until its slower read ends", async () => {
    let inFlight = 0;
    let most = 0;
    const service = StaffAccessModelShutdownProjectsService.create({
      evaluators: createApiFixture<EvaluatorApi>({
        findModelUses: async () => [],
        findPinnedWorkflowVersionIds: async () => [],
      }),
      monitors: createApiFixture<MonitorApi>({ findEnabledOnModels: async () => [] }),
      gateway: createApiFixture<GatewayApi>({}),
      workflows: createApiFixture<WorkflowApi>({
        countByModel: async ({ models: [model = ""] }) =>
          PROJECT_IDS.map((projectId) => ({ projectId, model, workflows: 1 })),
      }),
      modelProviders: createApiFixture<ModelProviderApi>({ countDefaultsByModel: async () => [] }),
      topics: createApiFixture<TopicApi>({}),
      projects: createApiFixture<ProjectApi>({
        listNamesByIds: async ({ projectIds }) =>
          projectIds.map((id) => ({
            id,
            name: id,
            slug: id,
            teamId: "team_1",
            organizationId: `org_${id}`,
            isPersonal: false,
            ownerUserId: null,
            kind: "application",
          })),
      }),
      entitlements: createApiFixture<EntitlementApi>({}),
      traces: createApiFixture<TraceApi>({
        countIngestionByProject: async () => {
          throw new Error("store is down");
        },
      }),
      evaluations: createApiFixture<EvaluationApi>({
        findLastEvaluations: async () => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight -= 1;
          return [];
        },
      }),
    });

    const { organizationsUnread } = await service.shutdownProjects({
      input: {},
      at: Temporal.Instant.from("2026-12-26T12:00:00Z"),
    });

    expect(organizationsUnread).toHaveLength(20);
    expect(most).toBe(8);
  });
});
