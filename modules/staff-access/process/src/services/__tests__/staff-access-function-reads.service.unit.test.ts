import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

/** @see modules/staff-access/specs/staff-access-functions.feature */
import { MemoryStaffAccessChannels } from "../../channels/memory/memory.staff-access.channels.ts";
import { StaffAccessTraceFunctionReadsService } from "../../features/traces/services/staff-access-trace-function-reads.service.ts";
import { StaffAccessActivityFunctionReadsService } from "../staff-access-activity-function-reads.service.ts";
import { StaffAccessBillingFunctionReadsService } from "../staff-access-billing-function-reads.service.ts";
import { StaffAccessExperimentFunctionReadsService } from "../staff-access-experiment-function-reads.service.ts";
import { StaffAccessFunctionReadsService } from "../staff-access-function-reads.service.ts";
import { StaffAccessLangyFunctionReadsService } from "../staff-access-langy-function-reads.service.ts";
import { StaffAccessObservabilityFunctionReadsService } from "../staff-access-observability-function-reads.service.ts";
import { StaffAccessPeopleFunctionReadsService } from "../staff-access-people-function-reads.service.ts";
import { StaffAccessPlatformFunctionReadsService } from "../staff-access-platform-function-reads.service.ts";
import { StaffAccessProviderFunctionReadsService } from "../staff-access-provider-function-reads.service.ts";
import { StaffAccessTelemetryFunctionReadsService } from "../staff-access-telemetry-function-reads.service.ts";
import { StaffAccessTopicFunctionReadsService } from "../staff-access-topic-function-reads.service.ts";
import { inFlightCounter } from "./support/in-flight.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");

/** An organization of `count` projects, each with one evaluator that ran in the range. */
function evaluatorErrorsOver({ count }: { count: number }) {
  const projectIds = Array.from(
    { length: count },
    (_, index) => `project_${String(index).padStart(4, "0")}`,
  );
  const monitorReadsFor = new Set<string>();
  const { counter, track } = inFlightCounter();
  const reads = StaffAccessFunctionReadsService.create({
    organizations: createApiFixture({}),
    projects: createApiFixture<Pick<ProjectApi, "listIdsByOrganization">>({
      listIdsByOrganization: async () => projectIds,
    }),
    featureFlags: createApiFixture({}),
    entitlements: createApiFixture({}),
    traces: createApiFixture({}),
    evaluations: createApiFixture<Pick<EvaluationApi, "countEvaluatorOutcomes">>({
      countEvaluatorOutcomes: async (input) =>
        input.projectIds.map((projectId) => ({
          projectId,
          evaluatorId: "monitor_1",
          evaluatorType: "langevals/llm_boolean",
          runs: 3,
          errors: 1,
          skipped: 0,
          errorsByCode: [{ code: "timeout", count: 1 }],
          lastErrorAt: null,
        })),
    }),
    monitors: createApiFixture<Pick<MonitorApi, "getAllByIds">>({
      getAllByIds: ({ projectId }) => {
        monitorReadsFor.add(projectId);
        return track([]);
      },
    }),
    apiKeys: createApiFixture({}),
    ops: createApiFixture({}),
    auth: createApiFixture({}),
    telemetry: StaffAccessTelemetryFunctionReadsService.create({ ops: createApiFixture({}) }),
    langy: StaffAccessLangyFunctionReadsService.create({
      langy: createApiFixture({}),
      projects: createApiFixture({}),
    }),
    people: StaffAccessPeopleFunctionReadsService.create({
      organizations: createApiFixture({}),
      users: createApiFixture({}),
      entitlements: createApiFixture({}),
    }),
    activity: StaffAccessActivityFunctionReadsService.create({
      organizations: createApiFixture({}),
      projects: createApiFixture({}),
      codingAgents: createApiFixture({}),
      gateway: createApiFixture({}),
      instantEvals: createApiFixture({}),
      traces: createApiFixture({}),
      evaluations: createApiFixture({}),
      scenarios: createApiFixture({}),
      auth: createApiFixture({}),
      entitlements: createApiFixture({}),
    }),
    platform: StaffAccessPlatformFunctionReadsService.create({
      ops: createApiFixture({}),
      langy: createApiFixture({}),
      projects: createApiFixture({}),
      dataRetention: createApiFixture({}),
      traces: createApiFixture({}),
      evaluations: createApiFixture({}),
      organizations: createApiFixture({}),
      monitors: createApiFixture({}),
      entitlements: createApiFixture({}),
      auth: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
      lease: createApiFixture({}),
    }),
    billing: StaffAccessBillingFunctionReadsService.create({ billing: createApiFixture({}) }),
    experiments: StaffAccessExperimentFunctionReadsService.create({
      projects: createApiFixture({}),
      experiments: createApiFixture({}),
    }),
    observability: StaffAccessObservabilityFunctionReadsService.create({
      channels: MemoryStaffAccessChannels.create(),
    }),
    providers: StaffAccessProviderFunctionReadsService.create({
      modelProviders: createApiFixture({}),
      gateway: createApiFixture({}),
      projects: createApiFixture({}),
      organizations: createApiFixture({}),
    }),
    topics: StaffAccessTopicFunctionReadsService.create({
      projects: createApiFixture({}),
      topics: createApiFixture({}),
    }),
    platformTraces: StaffAccessTraceFunctionReadsService.create({
      tempo: { configured: false },
      slots: { run: ({ read }) => read() },
      projects: createApiFixture({}),
      organizations: createApiFixture({}),
    }),
  });
  return { reads, monitorReadsFor, counter };
}

describe("org.evaluator_errors", () => {
  describe("when the organization's evaluators run in many projects", () => {
    /** @scenario "org.evaluator_errors reads monitors at most 8 projects at a time" */
    it("reads every project's monitors, at most 8 projects at a time", async () => {
      const { reads, monitorReadsFor, counter } = evaluatorErrorsOver({ count: 300 });

      const answered = await reads.run({
        name: "org.evaluator_errors",
        input: { since: "2026-10-30T10:00:00Z", limit: 200 },
        organizationId: "org_large",
        at: AT,
        call: { requestId: "request_1", eventId: "event_1" },
      });

      expect(answered).toMatchObject({ total: 300, truncated: true });
      expect(monitorReadsFor.size).toBe(300);
      expect(counter.most).toBeGreaterThan(1);
      expect(counter.most).toBeLessThanOrEqual(8);
    });
  });
});
