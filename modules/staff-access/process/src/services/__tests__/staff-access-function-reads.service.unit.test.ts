import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

/** @see modules/staff-access/specs/staff-access-functions.feature */
import { MemoryStaffAccessChannels } from "../../channels/memory/memory.staff-access.channels.ts";
import { StaffAccessLogFunctionReadsService } from "../../features/logs/services/staff-access-log-function-reads.service.ts";
import { StaffAccessTraceFunctionReadsService } from "../../features/traces/services/staff-access-trace-function-reads.service.ts";
import { StaffAccessActivityFunctionReadsService } from "../staff-access-activity-function-reads.service.ts";
import { StaffAccessBillingFunctionReadsService } from "../staff-access-billing-function-reads.service.ts";
import { StaffAccessDigestFunctionService } from "../staff-access-digest-function.service.ts";
import { StaffAccessErasureFunctionService } from "../staff-access-erasure-function.service.ts";
import { StaffAccessExperimentFunctionReadsService } from "../staff-access-experiment-function-reads.service.ts";
import { StaffAccessExperimentReplayFunctionService } from "../staff-access-experiment-replay-function.service.ts";
import { StaffAccessFunctionReadsService } from "../staff-access-function-reads.service.ts";
import { StaffAccessInstantEvalFunctionService } from "../staff-access-instant-eval-function.service.ts";
import { StaffAccessLangyFunctionReadsService } from "../staff-access-langy-function-reads.service.ts";
import { StaffAccessObservabilityFunctionReadsService } from "../staff-access-observability-function-reads.service.ts";
import { StaffAccessOnlineEvaluationConfigReadsService } from "../staff-access-online-evaluation-config-reads.service.ts";
import { StaffAccessOnlineEvaluationMoveReadsService } from "../staff-access-online-evaluation-move-reads.service.ts";
import { StaffAccessPeopleFunctionReadsService } from "../staff-access-people-function-reads.service.ts";
import { StaffAccessPlatformFunctionReadsService } from "../staff-access-platform-function-reads.service.ts";
import { StaffAccessPrivacyFunctionService } from "../staff-access-privacy-function.service.ts";
import { StaffAccessProviderFunctionReadsService } from "../staff-access-provider-function-reads.service.ts";
import { StaffAccessStoredErrorFunctionService } from "../staff-access-stored-error-function.service.ts";
import { StaffAccessStoredRetentionFunctionService } from "../staff-access-stored-retention-function.service.ts";
import { StaffAccessTelemetryFunctionReadsService } from "../staff-access-telemetry-function-reads.service.ts";
import { StaffAccessTopicFunctionReadsService } from "../staff-access-topic-function-reads.service.ts";
import { inFlightCounter } from "./support/in-flight.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");

/** An organization of `count` projects, each with one evaluator that ran in the range. */
function evaluatorErrorsOver({
  count,
  typeOf = () => "langevals/llm_boolean",
  idOf = () => "monitor_1",
  monitorIds = [],
}: {
  count: number;
  typeOf?: (index: number) => string;
  idOf?: (index: number) => string;
  monitorIds?: readonly string[];
}) {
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
        input.projectIds.map((projectId, index) => ({
          projectId,
          evaluatorId: idOf(index),
          evaluatorType: typeOf(index),
          runs: 3,
          errors: 1,
          skipped: 0,
          errorsByCode: [{ code: "timeout", count: 1 }],
          lastErrorAt: null,
        })),
    }),
    monitors: createApiFixture<Pick<MonitorApi, "getAllByIds">>({
      getAllByIds: ({ projectId, monitorIds: asked }) => {
        monitorReadsFor.add(projectId);
        const found = asked
          .filter((id) => monitorIds.includes(id))
          .map((id) => ({ id, projectId, enabled: true, createdById: null, autoPausedAt: null }));
        return track(found as never);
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
      logs: createApiFixture({}),
      metrics: createApiFixture({}),
      gateway: createApiFixture({}),
      billing: createApiFixture({}),
      automations: createApiFixture({}),
      evaluators: createApiFixture({}),
      modelShutdowns: createApiFixture({}),
      modelShutdownProjects: createApiFixture({}),
      lease: createApiFixture({}),
    }),
    billing: StaffAccessBillingFunctionReadsService.create({ billing: createApiFixture({}) }),
    experiments: StaffAccessExperimentFunctionReadsService.create({
      projects: createApiFixture({}),
      experiments: createApiFixture({}),
    }),
    experimentReplay: StaffAccessExperimentReplayFunctionService.create({
      projects: createApiFixture({}),
      ops: createApiFixture({}),
    }),
    erasures: StaffAccessErasureFunctionService.create({
      organizations: createApiFixture({}),
      projects: createApiFixture({}),
      traces: createApiFixture({}),
    }),
    storedErrors: StaffAccessStoredErrorFunctionService.create({
      evaluations: createApiFixture({}),
      experiments: createApiFixture({}),
      scenarios: createApiFixture({}),
    }),
    storedRetention: StaffAccessStoredRetentionFunctionService.create({
      projects: createApiFixture({}),
      dataRetention: createApiFixture({}),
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
    onlineEvaluationMove: StaffAccessOnlineEvaluationMoveReadsService.create({
      monitors: createApiFixture({}),
    }),
    onlineEvaluations: StaffAccessOnlineEvaluationConfigReadsService.create({
      projects: createApiFixture({}),
      monitors: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
    }),
    digest: StaffAccessDigestFunctionService.create({ digest: createApiFixture({}) }),
    instantEval: StaffAccessInstantEvalFunctionService.create({ judge: createApiFixture({}) }),
    privacy: StaffAccessPrivacyFunctionService.create({
      projects: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
    }),
    platformTraces: StaffAccessTraceFunctionReadsService.create({
      tempo: { configured: false },
      slots: { run: ({ read }) => read() },
      projects: createApiFixture({}),
      organizations: createApiFixture({}),
    }),
    logs: StaffAccessLogFunctionReadsService.create({
      logs: { configured: false },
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
        call: { requestId: "request_1", approverUserId: "user_olivia", eventId: "event_1" },
      });

      expect(answered).toMatchObject({ total: 300, truncated: true });
      expect(monitorReadsFor.size).toBe(300);
      expect(counter.most).toBeGreaterThan(1);
      expect(counter.most).toBeLessThanOrEqual(8);
    });
  });
});

describe("org.evaluator_errors stored types and ids", () => {
  const ANSWERS: readonly (readonly [stored: string, answered: string])[] = [
    ["langevals/llm_boolean", "langevals/llm_boolean"],
    ["custom", "custom"],
    ["workflow", "workflow"],
    ["code/evaluator_000000DSAmM5ZgQZkV7EmFkSm3CUb", "code"],
    ["custom/workflow_000000DSAmM5ZgQZkV7EmFkSm3CUc", "workflow"],
    ["custom/project_phoenix_layoffs_q3", "workflow"],
    ["project_phoenix_layoffs_q3", "other"],
    ["Escalate if Jane Doe (jane.doe@acme.test) complains about invoice 4471", "other"],
    ["jane.doe@acme.test", "other"],
    ["constructor", "other"],
    ["", "other"],
  ];

  /** @scenario "org.evaluator_errors answers a stored evaluator type only from the product's own set" */
  it("answers a built-in, custom or workflow type as stored, a code check as code, else other", async () => {
    const { reads } = evaluatorErrorsOver({
      count: ANSWERS.length,
      typeOf: (index) => ANSWERS[index]?.[0] ?? "",
    });

    const answered = await reads.run({
      name: "org.evaluator_errors",
      input: { since: "2026-10-30T10:00:00Z", limit: 200 },
      organizationId: "org_acme",
      at: AT,
      call: { requestId: "request_1", approverUserId: "user_olivia", eventId: "event_1" },
    });

    expect(answered.items.map((item) => item.evaluatorType)).toEqual(
      ANSWERS.map(([, plain]) => plain),
    );
  });

  /** @scenario "org.evaluator_errors answers an evaluator id only when it is one of the project's monitors" */
  it("keeps a monitor's id and masks any other id with a stable digest", async () => {
    const ids = ["monitor_000000DSAtamlpGLMSzSXIFumsPIo", "customeval_jane_doe_complaints"];
    const { reads } = evaluatorErrorsOver({
      count: 2,
      idOf: (index) => ids[index] ?? "",
      monitorIds: [ids[0] ?? ""],
    });
    const call = () =>
      reads.run({
        name: "org.evaluator_errors",
        input: { since: "2026-10-30T10:00:00Z", limit: 200 },
        organizationId: "org_acme",
        at: AT,
        call: { requestId: "request_1", approverUserId: "user_olivia", eventId: "event_1" },
      });

    const first = await call();
    const second = await call();

    const answeredIds = first.items.map((item) => item.evaluatorId);
    expect(answeredIds[0]).toBe("monitor_000000DSAtamlpGLMSzSXIFumsPIo");
    expect(answeredIds[1]).toMatch(/^other:[0-9a-f]{16}$/);
    expect(JSON.stringify(first)).not.toContain("jane");
    expect(second.items.map((item) => item.evaluatorId)).toEqual(answeredIds);
  });
});
