/**
 * @vitest-environment node
 * A gateway guardrail on a code evaluator runs the code of the version its monitor resolves, with
 * the real monitor, evaluator and evaluation modules composed over memory.
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { CODE_EVALUATOR_CHECK_PREFIX, EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { type StudioClientEvent, WorkflowApi } from "@langwatch/workflow-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../app/__tests__/evaluation.fixture.ts";
import { buildMonitor } from "./support/evaluation-execution.fixtures.ts";

const PROJECT_ID = "project-1";
const caller = { type: "user", id: "user_ada" } as const;

function codeConfig(code: string) {
  return {
    code,
    inputs: [
      { identifier: "input", type: "str" },
      { identifier: "output", type: "str" },
    ],
    outputs: [{ identifier: "passed", type: "bool" }],
  };
}

/** The code each run sent to the sandbox, read off the ephemeral workflow. */
function codeOf(event: StudioClientEvent): unknown {
  if (event.type !== "execute_flow") return undefined;
  const node = event.payload.workflow.nodes.find((candidate) => candidate.id === "code_evaluator");
  return (node?.data as { parameters?: { value?: unknown }[] } | undefined)?.parameters?.[0]?.value;
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A code guardrail at version 1 ("version one") and 2 ("version two"), production on 1. */
async function guardrailOverCodeVersions({ label }: { label: string | null }) {
  const ran: StudioClientEvent[] = [];
  const evaluators = evaluatorOverMemory({
    workflows: {
      enrichStudioEvent: async ({ event }) => event,
      executeStudioEventSync: async ({ event }) => {
        ran.push(event);
        return { status: "success", result: { passed: true } };
      },
    },
  });
  const created = await evaluators.create({
    id: "evaluator_code",
    projectId: PROJECT_ID,
    name: "Judge",
    type: "code",
    config: codeConfig("version one"),
    caller,
  });
  await evaluators.update({
    id: created.id,
    projectId: PROJECT_ID,
    data: { config: codeConfig("version two") },
    caller,
  });
  await evaluators.assignLabel({
    projectId: PROJECT_ID,
    evaluatorId: created.id,
    label: "production",
    version: 1,
    caller,
  });
  const { version: _version, ...joined } = await evaluators.getById({
    id: created.id,
    projectId: PROJECT_ID,
  });
  const monitors = monitorsOverMemory({
    evaluators,
    seed: [
      buildMonitor({
        id: "monitor_guardrail",
        projectId: PROJECT_ID,
        checkType: `${CODE_EVALUATOR_CHECK_PREFIX}${created.id}`,
        executionMode: "AS_GUARDRAIL",
        evaluatorId: created.id,
        evaluatorLabel: label,
        evaluator: joined,
      }),
    ],
  });

  const process = await bootInstalledProcess({
    role: "api",
    modules: [installableEvaluation],
    config: { evaluation: EVALUATION_TEST_CONFIG },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({ token: ModelProviderApi, instance: createApiFixture<ModelProviderApi>() }),
      testPeer({
        token: FeatureFlagApi,
        instance: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      }),
      testPeer({ token: EvaluatorApi, instance: evaluators }),
      testPeer({ token: MonitorApi, instance: monitors }),
      testPeer({ token: DatasetApi, instance: createApiFixture<DatasetApi>() }),
      testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
      testPeer({ token: InstantEvalJudgeApi, instance: createApiFixture<InstantEvalJudgeApi>() }),
      testPeer({ token: AnalyticsApi, instance: createApiFixture<AnalyticsApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          getPlatformDefaultRetentionDays: () => 30,
        }),
      }),
    ],
  });
  stops.push(() => process.stop());
  const evaluation = process.service(EvaluationApi);

  /** What the gateway does per guardrail: list its monitor, then check it as listed. */
  const check = async () => {
    const [monitor] = await monitors.listEnabledGuardrailMonitors({
      projectId: PROJECT_ID,
      evaluatorIds: [created.id],
    });
    if (!monitor) throw new Error("no guardrail monitor listed");
    const outcome = await evaluation.checkGuardrail({
      projectId: PROJECT_ID,
      evaluatorType: monitor.checkType,
      settings: (monitor.parameters ?? {}) as Record<string, unknown>,
      evaluatorVersion: monitor.evaluatorVersion ?? null,
      data: { input: "hello", output: "hi" },
      direction: "response",
      guardrail: { id: "guardrail-1", name: "Judge", monitorId: monitor.id },
    });
    return { monitor, outcome };
  };
  return { check, ran };
}

describe("given a code guardrail whose production label points at version 1 of 2", () => {
  describe("when the gateway checks a guardrail pinned to that label", () => {
    /** @scenario A gateway guardrail runs the code of the version its monitor resolves */
    it("runs version 1's code", async () => {
      const { check, ran } = await guardrailOverCodeVersions({ label: "production" });

      const { monitor, outcome } = await check();

      expect(monitor.evaluatorVersion).toBe(1);
      expect(outcome).toMatchObject({ status: "evaluated", result: { status: "processed" } });
      expect(ran.map(codeOf)).toEqual(["version one"]);
    });
  });

  describe("when the gateway checks a guardrail with no label", () => {
    /** @scenario A gateway guardrail runs the code of the version its monitor resolves */
    it("runs the latest code", async () => {
      const { check, ran } = await guardrailOverCodeVersions({ label: null });

      const { monitor } = await check();

      expect(monitor.evaluatorVersion).toBe(2);
      expect(ran.map(codeOf)).toEqual(["version two"]);
    });
  });
});
