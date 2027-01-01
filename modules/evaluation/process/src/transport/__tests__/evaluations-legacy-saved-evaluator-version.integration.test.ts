/**
 * @vitest-environment node
 * A saved evaluator called through the evaluate door at a label runs that version, with the real
 * evaluation and evaluator modules composed over memory.
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { bindMiddlewareContext, createRestRuntime } from "@langwatch/api/rest";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { type StudioClientEvent, WorkflowApi } from "@langwatch/workflow-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../../app/__tests__/evaluation.fixture.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const caller = { type: "user", id: "user_ada" } as const;

function codeConfig(code: string) {
  return {
    code,
    inputs: [{ identifier: "output", type: "str" }],
    outputs: [
      { identifier: "passed", type: "bool" },
      { identifier: "score", type: "float" },
    ],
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

/** A code evaluator at version 1 ("version one") and 2 ("version two"), production on 1. */
async function doorOverCodeVersions() {
  const ran: StudioClientEvent[] = [];
  const evaluators = evaluatorOverMemory({
    workflows: {
      enrichStudioEvent: async ({ event }) => event,
      executeStudioEventSync: async ({ event }) => {
        ran.push(event);
        return { status: "success", result: { passed: true, score: 1 } };
      },
    },
  });
  const created = await evaluators.create({
    id: "evaluator_code",
    projectId: PROJECT_ID,
    name: "Judge",
    slug: "judge",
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
      testPeer({
        token: MonitorApi,
        instance: createApiFixture<MonitorApi>({ findBySlug: async () => [] }),
      }),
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
  const rest = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: {
      authorize: () => ({ permitted: true }) as never,
      authenticate: () => ({
        actor: { type: "user", id: "user-1" },
        scope: { tier: "project", id: PROJECT_ID },
      }),
    },
  });
  const app = rest.mount(evaluationsLegacyRest.router(), {
    middlewareContext: [
      bindMiddlewareContext(guardrailCallCredential, () => ({ principal: null })),
    ],
    app: () => evaluation,
    onError: (error, context) => context.json({ error: String(error) }, 500),
  });
  const call = (path: string, extra: Record<string, unknown> = {}) =>
    app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { output: "hi" }, ...extra }),
      }),
    );
  return { call, ran };
}

describe("given a code evaluator whose production label points at version 1 of 2", () => {
  describe("when the evaluate door names it at that label", () => {
    /** @scenario A saved code evaluator called at a label runs the code of that version */
    it("runs version 1's code", async () => {
      const { call, ran } = await doorOverCodeVersions();

      await call("/api/evaluations/evaluators/judge:production/evaluate");

      expect(ran.map(codeOf)).toEqual(["version one"]);
    });
  });

  describe("when the evaluate door names it at that label as a guardrail", () => {
    /** @scenario A saved code evaluator called at a label runs the code of that version */
    it("runs version 1's code", async () => {
      const { call, ran } = await doorOverCodeVersions();

      await call("/api/evaluations/evaluators/judge:production/evaluate", { as_guardrail: true });

      expect(ran.map(codeOf)).toEqual(["version one"]);
    });
  });

  describe("when the door names it with no label", () => {
    it("runs the latest code", async () => {
      const { call, ran } = await doorOverCodeVersions();

      await call("/api/evaluations/evaluators/judge/evaluate");

      expect(ran.map(codeOf)).toEqual(["version two"]);
    });
  });
});
