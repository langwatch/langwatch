/** @see modules/evaluation/specs/online-evaluation-microbatch.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../../../../repositories/memory/memory.evaluation-microbatch-queue.repository.ts";
import { queuedTraceOf } from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchFlagService } from "../evaluation-microbatch-flag.service.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const PROJECT = "project-microbatch";
const MONITOR = "monitor-microbatch";
const ORGANIZATION = "organization-1";

const monitor = buildMonitor({
  id: MONITOR,
  projectId: PROJECT,
  enabled: true,
  executionMode: "ON_MESSAGE",
  level: "trace",
  query: "SELECT TraceId, CapturedInput AS question FROM traces",
  matchPlan: {
    version: 2,
    mode: "microbatch",
    conditions: [
      {
        text: "positionCaseInsensitive(CapturedInput, 'refund') > 0",
        kind: "custom",
        reads: [],
        runsOn: "trace_microbatch",
        dependsOn: null,
        filter: null,
      },
    ],
    end: null,
    reads: [],
    dependsOn: [],
    variables: [{ name: "question", appFunction: null, text: "CapturedInput", source: null }],
  },
});

/** One project with one queued trace its statement matches. */
async function queuedProject({ getStanding }: { getStanding: AuthzApi["getStanding"] }) {
  const queue = MemoryEvaluationMicrobatchQueueRepository.create();
  await queue.enqueue({
    projectId: PROJECT,
    monitorId: MONITOR,
    slot: "trace-1",
    entry: queuedTraceOf({
      tenantId: PROJECT,
      traceId: "trace-1",
      evaluationId: "evaluation-1",
      evaluatorId: MONITOR,
      evaluatorType: "langevals/llm_boolean",
      occurredAt: 0,
    }),
    now: 0,
    maxQueued: 10,
  });
  const findOrganizationId = vi.fn<ProjectApi["findOrganizationId"]>(async () => ORGANIZATION);
  const projects = createApiFixture<ProjectApi>({ findOrganizationId });
  const judged: string[] = [];
  const runner = EvaluationMicrobatchRunService.create({
    queue,
    flag: EvaluationMicrobatchFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects,
    }),
    monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
    projects,
    authz: createApiFixture<AuthzApi>({ getStanding }),
    analytics: createApiFixture<AnalyticsApi>({
      resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
      resolveSavedBackgroundQueryProtections: async () => ({
        catalogue: { permissions: [] },
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      }),
      assertLangWatchQLWithinBounds: async () => undefined,
      validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
      hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
        rows: traceIds.map((TraceId) => ({ TraceId, question: "refund" })),
        isComplete: true,
      }),
    }),
    traces: createApiFixture<TraceApi>({ findExistingTraceIds: async () => [] }),
    lifecycle: { monitorQueryRefused: async () => undefined },
    dispatch: async (data) => {
      judged.push(data.traceId);
    },
    now: () => 1_000,
  });
  const queued = async () =>
    (await queue.takeDue({ projectId: PROJECT, monitorId: MONITOR, now: 1_000, limit: 10 })).map(
      (one) => one.slot,
    );
  return {
    run: () => runner.runProject({ projectId: PROJECT }),
    judged,
    queued,
    findOrganizationId,
  };
}

describe("a project's micro-batch run asking its organization's standing", () => {
  describe("when the standing cannot be read on one tick and can on the next", () => {
    /** @scenario "A micro-batch waits a tick when the organization's standing cannot be read" */
    it("ends without failing and keeps the queue, then judges it", async () => {
      let isReadable = false;
      const { run, judged, queued } = await queuedProject({
        getStanding: async () => {
          if (!isReadable) throw new Error("standing unreadable");
          return { person: true, organization: true };
        },
      });

      await expect(run()).resolves.toBeUndefined();
      expect(judged).toEqual([]);
      expect(await queued()).toEqual(["trace-1"]);

      isReadable = true;
      await run();
      expect(judged).toEqual(["trace-1"]);
      expect(await queued()).toEqual([]);
    });
  });

  describe("when the flag is on and the organization stands", () => {
    it("looks the organization up once for both and asks for the organization alone", async () => {
      const getStanding = vi.fn<AuthzApi["getStanding"]>(async () => ({
        person: true,
        organization: true,
      }));
      const { run, judged, findOrganizationId } = await queuedProject({ getStanding });

      await run();

      expect(judged).toEqual(["trace-1"]);
      expect(findOrganizationId).toHaveBeenCalledOnce();
      expect(getStanding.mock.calls).toEqual([[{ organizationId: ORGANIZATION, userId: null }]]);
    });
  });
});
