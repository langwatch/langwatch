/**
 * @vitest-environment node
 * A language check over the evaluate API, before and after the upgrade moved it, with the real
 * evaluation, evaluator and monitor modules over memory. Only the decision model is stood in.
 * @see modules/evaluator/specs/retired-evaluators.feature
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
import {
  EvaluatorApi,
  LANGUAGE_DETECTION,
  retiredEvaluatorTypes,
} from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi, instantEvalSkipped } from "@langwatch/instant-eval-judge-contract";
import {
  ModelNotConfiguredError,
  ModelProviderApi,
  type ModelProviderExecution,
} from "@langwatch/model-provider-contract";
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
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  EVALUATION_TEST_CONFIG,
  installableEvaluation,
} from "../../app/__tests__/evaluation.fixture.ts";
import { MemoryLangevalsChannel } from "../../channels/memory/memory.langevals.channel.ts";
import { evaluationsLegacyRest, guardrailCallCredential } from "../evaluations-legacy.rest.ts";

const PROJECT_ID = "project-1";
const caller = { type: "user", id: "user_ada" } as const;
const FRENCH = { check_for: "output_matches_language", expected_language: "FR" };
const DUTCH_REPLY = { input: "Waar is mijn bestelling?", output: "Uw bestelling komt morgen aan." };
const FRENCH_REPLY = { ...DUTCH_REPLY, output: "Votre commande arrive demain." };
const PROJECT_MODEL = "openai/gpt-6-luna";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * The door over one stored check. The model says a Dutch reply is wrong only when French is asked
 * for, so a check that lost its language would pass the reply.
 */
async function doorOver({
  config = {},
  parameters = {},
  isModelSetUp = true,
  isSaas = true,
  isEditorOn = !isSaas,
  isBlocking = !isSaas,
  hasAzureKeys = false,
  hasLangevals = false,
  isJudgeDown = false,
}: {
  config?: Record<string, unknown>;
  parameters?: Record<string, string>;
  isModelSetUp?: boolean;
  /** Self-hosted has no LangWatch Instant: only the project's normal model can judge there. */
  isSaas?: boolean;
  /** The new online evaluation editor. */
  isEditorOn?: boolean;
  /** Whether a guardrail call blocks what was not judged (ADR-282). */
  isBlocking?: boolean;
  /** The project has an Azure Safety provider with its keys. */
  hasAzureKeys?: boolean;
  /** The deployment names a langevals service, which passes whatever it is asked. */
  hasLangevals?: boolean;
  /** Every model call fails. */
  isJudgeDown?: boolean;
} = {}) {
  const asked: string[] = [];
  /** What the project has now; a test takes its default model away after the move. */
  const project = {
    hasDefault: isModelSetUp,
    providers: {} as Record<string, ModelProviderExecution>,
  };
  const evaluators = evaluatorOverMemory({ isSaas, azureSafety: hasAzureKeys });
  const judgeStructured: ModelProviderApi["judgeStructured"] = async (call) => {
    const { schema, ...sent } = call;
    const text = JSON.stringify(sent);
    asked.push(`${call.model}: ${text}`);
    if (isJudgeDown) throw new Error("the judge is down");
    const result = text.includes("is not in French") && text.includes(DUTCH_REPLY.output);
    const object = schema.parse({ reasoning: "Read.", result, label: "negative" });
    const cache = { cacheReadInputTokens: 0, cacheWriteInputTokens: 0 };
    const usage = { inputTokens: 80, outputTokens: 8, reasoningTokens: 0, ...cache };
    return { object, model: PROJECT_MODEL, usage, costUsd: 0.0004 };
  };
  const exact = { evaluatorType: "langevals/exact_match", settings: {} };
  const ids = { id: "french", projectId: PROJECT_ID, caller };
  await evaluators.create({
    ...ids,
    name: "French",
    slug: "french",
    type: "evaluator",
    config: exact,
  });
  // Only an earlier release could create one that names a retired id.
  const retired = { evaluatorType: LANGUAGE_DETECTION, ...config };
  await evaluators.update({ ...ids, data: { config: retired } });
  const monitors = monitorsOverMemory({ evaluators, seed: [] });
  const monitor = await monitors.create({
    projectId: PROJECT_ID,
    name: "French replies",
    checkType: LANGUAGE_DETECTION,
    preconditions: [],
    parameters,
    mappings: {},
    sample: 1,
    executionMode: "AS_GUARDRAIL",
    evaluatorId: "french",
  });

  const process = await bootInstalledProcess({
    role: "api",
    modules: [installableEvaluation],
    config: {
      evaluation: {
        ...EVALUATION_TEST_CONFIG,
        isSaas,
        ...(hasLangevals ? { langevalsEndpoint: "http://langevals.test" } : {}),
      },
    },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>() }),
      testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
      testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
      testPeer({
        token: WorkflowApi,
        instance: createApiFixture<WorkflowApi>({ findEvaluatorWorkflows: async () => [] }),
      }),
      testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
      testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
      testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
      testPeer({
        token: ModelProviderApi,
        instance: createApiFixture<ModelProviderApi>({
          resolveDecisionModel: async () => ({ kind: "langwatch" }),
          listDecisionModelsForProject: async () => [],
          findResolvedDefault: async () => null,
          getExecutionProviders: async () =>
            hasAzureKeys
              ? {
                  azure_safety: createApiFixture<ModelProviderExecution>({
                    provider: "azure_safety",
                    enabled: true,
                    customKeys: {
                      AZURE_CONTENT_SAFETY_ENDPOINT: "https://acme.test",
                      AZURE_CONTENT_SAFETY_KEY: "test",
                    },
                  }),
                }
              : project.providers,
          resolveModelForFeature: async ({ featureKey, projectId }) => {
            const role = "DEFAULT" as const;
            const displayName = "New evaluator model";
            if (!project.hasDefault) {
              const refused = { featureKey, role, featureDisplayName: displayName, projectId };
              throw new ModelNotConfiguredError(refused);
            }
            const feature = { key: featureKey, role, displayName, description: "" };
            return { model: PROJECT_MODEL, source: "role_default", scope: "project", feature };
          },
          assertEvaluatorModelEnabled: async () => {},
          prepareEvaluatorModelEnv: async ({ model }) => ({
            env: { X_LITELLM_model: model, X_LITELLM_api_base: "https://acme.openai.azure.com" },
            headers: {},
          }),
          judgeStructured,
        }),
      }),
      testPeer({
        token: FeatureFlagApi,
        instance: createApiFixture<FeatureFlagApi>({
          isEnabled: async (flag) => {
            if (flag === "release_guardrails_block_unjudged") return isBlocking;
            return flag === "release_online_evaluations_editor" ? isEditorOn : !isSaas;
          },
        }),
      }),
      testPeer({ token: EvaluatorApi, instance: evaluators }),
      testPeer({ token: MonitorApi, instance: monitors }),
      testPeer({ token: DatasetApi, instance: createApiFixture<DatasetApi>() }),
      testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
      testPeer({
        token: InstantEvalJudgeApi,
        instance: createApiFixture<InstantEvalJudgeApi>({
          judge: async ({ questions }) => {
            if (!isSaas) throw new Error("a self-hosted install has no LangWatch Instant");
            const instructions = questions[0]?.instructions ?? "";
            asked.push(instructions);
            const probability = instructions.includes("The right language is French.")
              ? 0.97
              : 0.02;
            return {
              outcome: "judged",
              judgement: isModelSetUp
                ? {
                    verdicts: [{ questionId: "judge", probability }],
                    inputTokens: 80,
                    isTextTruncated: false,
                  }
                : instantEvalSkipped("classifier_not_configured"),
              priceUsd: 0,
            };
          },
          routedSearchCall: async () => ({ outcome: "unrouted" }),
        }),
      }),
      testPeer({ token: AnalyticsApi, instance: createApiFixture<AnalyticsApi>() }),
      testPeer({
        token: ProjectApi,
        instance: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-1",
        }),
      }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: NotificationService, instance: createApiFixture<NotificationService>() }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          getPlatformDefaultRetentionDays: () => 30,
          getResolvedForProject: async () => ({ traces: 365, scenarios: 30, experiments: 30 }),
        }),
      }),
    ],
  });
  stops.push(() => process.stop());
  // The queue the verdict is reported on: bootInstalledProcess opens no event pipeline.
  const evaluation = new Proxy(process.service(EvaluationApi), {
    get: (target, key, receiver) =>
      key === "reportEvaluation" ? async () => undefined : Reflect.get(target, key, receiver),
  });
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
  const call = async (path: string, extra: Record<string, unknown> = {}) => {
    const response = await app.fetch(
      new Request(`http://api.test/api/${path}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: DUTCH_REPLY, ...extra }),
      }),
    );
    return (await response.json()) as Record<string, unknown>;
  };
  const move = () =>
    evaluators.moveToEngines({
      projectId: PROJECT_ID,
      dryRun: false,
      monitorParameters: { french: [parameters] },
    });
  return { call, move, asked, project, monitorSlug: monitor.slug };
}

describe("a check that wants a French reply, given a Dutch one", () => {
  /** @scenario "A language is kept wherever a run reads it from" */
  it("fails when the call by the old id names the language", async () => {
    const { call, asked } = await doorOver();

    const named = await call(`evaluations/${LANGUAGE_DETECTION}`, { settings: FRENCH });
    const unnamed = await call(`evaluations/${LANGUAGE_DETECTION}`);

    expect(named).toMatchObject({ status: "processed", passed: false, score: 0, label: "true" });
    expect(unnamed).toMatchObject({ status: "processed", passed: true });
    expect(asked).toHaveLength(2);
  });

  /** @scenario "A language is kept wherever a run reads it from" */
  it.each([
    ["the evaluator's settings", { config: { settings: FRENCH } }, "evaluations/evaluators/french"],
    ["the top level of its config", { config: FRENCH }, "evaluations/evaluators/french"],
    ["its online evaluation", { parameters: FRENCH }, undefined],
  ])("fails before and after the move with the language in %s", async (_where, stored, path) => {
    const { call, move, asked, monitorSlug } = await doorOver({
      ...stored,
      isEditorOn: true,
    });
    const door = path ?? `guardrails/${monitorSlug}`;

    const before = await call(door);
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });
    const after = await call(door);

    expect(before).toMatchObject({ status: "processed", passed: false, score: 0 });
    expect(after).toMatchObject({ status: "processed", passed: false, score: 0 });
    expect(asked[1]).toBe(asked[0]);
    expect(asked[1]).not.toContain("Waar is mijn bestelling?");
  });
});

describe("a check moved without a model, over the evaluate API", () => {
  const anthropic = createApiFixture<ModelProviderExecution>({
    provider: "anthropic",
    enabled: true,
    isSystem: false,
    customKeys: { ANTHROPIC_API_KEY: "test" },
    customModels: undefined,
    serverAddress: undefined,
  });

  /** @scenario "A moved check goes on asking the project's default model" */
  it.each(["evaluations", "guardrails"])(
    "asks the project's default model, then one of its own, then none, at /%s",
    async (door) => {
      const { call, move, asked, project } = await doorOver({
        config: { settings: FRENCH },
        isEditorOn: true,
      });
      expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });
      const path = `${door}/evaluators/french`;

      const onDefault = await call(path);
      project.hasDefault = false;
      project.providers = { anthropic };
      const onOwn = await call(path);
      project.providers = {};
      const onNone = await call(path);

      expect([onDefault, onOwn]).toMatchObject([{ passed: false }, { passed: false }]);
      expect(asked.map((sent) => sent.split(": ")[0])).toEqual([
        PROJECT_MODEL,
        "anthropic/claude-haiku-5-5",
      ]);
      expect(onNone).toMatchObject({
        status: "error",
        details: expect.stringContaining("Settings > Model Providers"),
      });
    },
  );
});

describe("a check saved or called with a model of its own", () => {
  const model = "anthropic/claude-sonnet-5-5";

  /** @scenario "A check whose old settings held no model runs on the model it is given" */
  it("asks that model by the old id and as a saved check, though its old settings held none", async () => {
    const settings = { ...FRENCH, model };
    const { call, asked } = await doorOver({ isSaas: false, config: { settings } });

    const named = await call(`evaluations/${LANGUAGE_DETECTION}`, { settings });
    const saved = await call("evaluations/evaluators/french");
    const unnamed = await call(`evaluations/${LANGUAGE_DETECTION}`, { settings: FRENCH });

    expect([named, saved, unnamed]).toMatchObject(
      Array.from({ length: 3 }, () => ({ status: "processed", passed: false })),
    );
    expect(asked.map((sent) => sent.split(": ")[0])).toEqual([model, model, PROJECT_MODEL]);
  });
});

describe("an older check called with an Azure model, the new editor off", () => {
  const model = "azure/gpt-6.1-terra";
  const data = { ...DUTCH_REPLY, expected_output: "Votre commande arrive demain." };
  const similar = { field: "output", rule: "is_similar_to", value: "It ships tomorrow." };

  /** The langevals evaluators a call reaches, each of which passes. */
  function langevalsCalls() {
    const urls: string[] = [];
    vi.spyOn(MemoryLangevalsChannel.prototype, "post").mockImplementation(async ({ url }) => {
      urls.push(url);
      return Response.json([{ status: "processed", passed: true, score: 1, label: "neutral" }]);
    });
    onTestFinished(() => void vi.restoreAllMocks());
    return urls;
  }

  /** @scenario "An Azure model given to an older check judges it" */
  it.each(["ragas/bleu_score", "ragas/rouge_score"])(
    "asks that model whether the texts of %s say the same, and answers passed",
    async (evaluatorType) => {
      const urls = langevalsCalls();
      const { call, asked } = await doorOver({ hasLangevals: true });

      const answered = await call(`evaluations/${evaluatorType}`, { settings: { model }, data });

      expect(answered).toMatchObject({
        status: "processed",
        passed: false,
        details: expect.stringContaining(`Ran as langevals/llm_boolean on ${model}.`),
      });
      expect(asked.map((sent) => sent.split(": ")[0])).toEqual([model]);
      expect(urls).toEqual([]);
    },
  );

  /** @scenario "An Azure model given to an older check judges it" */
  it.each([
    { id: "langevals/sentiment", settings: {}, judge: "langevals/llm_category" },
    { id: "langevals/similarity", settings: similar, judge: "langevals/llm_boolean" },
    { id: LANGUAGE_DETECTION, settings: FRENCH, judge: "langevals/llm_boolean" },
  ])("sends langevals the judge $id became, on that model", async ({ id, settings, judge }) => {
    const urls = langevalsCalls();
    const { call, asked } = await doorOver({ hasLangevals: true });

    const answered = await call(`evaluations/${id}`, { settings: { ...settings, model }, data });

    expect(answered).toMatchObject({
      status: "processed",
      details: expect.stringContaining(`Ran as ${judge} on ${model}.`),
    });
    expect(urls).toEqual([`http://langevals.test/${judge}/evaluate`]);
    expect(asked).toEqual([]);
  });
});

describe("a guardrail call by the old id", () => {
  const guardrail = `guardrails/${encodeURIComponent(LANGUAGE_DETECTION)}`;

  /** @scenario "A guardrail by the old id that was not judged does not pass" */
  it("does not pass when its judge answers an error", async () => {
    const { call } = await doorOver({ isModelSetUp: false });

    expect(await call(guardrail)).toMatchObject({ status: "error", passed: false });
  });

  /** @scenario "A guardrail by the old id that was not judged does not pass" */
  it("does not pass when there is no language to compare with", async () => {
    const { call, asked } = await doorOver();

    const answered = await call(guardrail, { data: { ...DUTCH_REPLY, input: " " } });

    expect(answered).toMatchObject({
      status: "skipped",
      passed: false,
      details: expect.stringContaining("no expected language"),
    });
    expect(asked).toEqual([]);
  });

  /** @scenario "A guardrail on a category evaluator without failing categories passes" */
  it.each([false, true])("passes with the sentiment, the new editor on: %s", async (isEditorOn) => {
    const { call } = await doorOver({ isSaas: false, isEditorOn });

    expect(await call("guardrails/langevals%2Fsentiment")).toMatchObject({
      status: "processed",
      label: "negative",
      passed: true,
    });
  });

  /** @scenario "A guardrail whose service was never set up still lets the text through" */
  it.each([false, true])("passes with no keys, the new editor on: %s", async (isEditorOn) => {
    const { call, asked } = await doorOver({ isEditorOn });

    expect(await call("guardrails/azure%2Fjailbreak")).toMatchObject({
      status: "skipped",
      passed: true,
      details: expect.stringContaining("Azure Safety provider not configured"),
    });
    expect(asked).toEqual([]);
  });

  /** @scenario "With the new editor off a guardrail that was not judged answers as it did before" */
  it.each([false, true])(
    "has its keys and its judge fails, blocking what was not judged: %s",
    async (isBlocking) => {
      const setUp = { hasAzureKeys: true, isModelSetUp: false, isEditorOn: true, isBlocking };
      const { call, asked } = await doorOver(setUp);

      expect(await call("guardrails/azure%2Fjailbreak")).toMatchObject({
        status: "error",
        passed: !isBlocking,
      });
      // No model of the project's own is left to ask.
      expect(asked).toEqual([]);
    },
  );

  /** @scenario "With the new editor off a guardrail that is sent no text passes" */
  it.each([false, true])("sent no text, blocking it: %s", async (isBlocking) => {
    const { call, asked } = await doorOver({ isEditorOn: true, isBlocking });

    const answered = await call("guardrails/langevals%2Fcompetitor_llm", {
      data: { input: "", output: "" },
    });

    expect(answered["passed"]).toBe(!isBlocking);
    expect(asked).toEqual([]);
  });

  /** @scenario "With no model at all the result says what to set up" */
  it("does not pass on a self-hosted install with no model, and says what to set up", async () => {
    const { call } = await doorOver({ isSaas: false, isModelSetUp: false });

    expect(await call(guardrail)).toMatchObject({
      status: "error",
      passed: false,
      details: expect.stringContaining("Settings > Model Providers"),
    });
  });
});

describe("a guardrail that wants a French reply, on a self-hosted install with no decision model", () => {
  const byOldId = `guardrails/${encodeURIComponent(LANGUAGE_DETECTION)}`;

  /** @scenario "A self-hosted guardrail without a decision model still judges" */
  it("is judged by the project's normal model when called by the old id", async () => {
    const { call, asked } = await doorOver({ isSaas: false });

    const dutch = await call(byOldId, { settings: FRENCH });
    const french = await call(byOldId, { settings: FRENCH, data: FRENCH_REPLY });

    expect(dutch).toMatchObject({
      status: "processed",
      passed: false,
      label: "true",
      details: expect.stringContaining(`on ${PROJECT_MODEL}.`),
    });
    expect(french).toMatchObject({ status: "processed", passed: true, label: "false" });
    expect(asked).toHaveLength(2);
    for (const each of asked) expect(each.startsWith(`${PROJECT_MODEL}: `)).toBe(true);
  });

  /** @scenario "A self-hosted guardrail without a decision model still judges" */
  it.each([
    ["the evaluator's settings", { config: { settings: FRENCH } }, "evaluators/french"],
    ["its online evaluation", { parameters: FRENCH }, undefined],
  ])(
    "is judged before and after the move with the language in %s",
    async (_where, stored, path) => {
      const { call, move, monitorSlug } = await doorOver({ ...stored, isSaas: false });
      const door = `guardrails/${path ?? monitorSlug}`;

      const before = [await call(door), await call(door, { data: FRENCH_REPLY })];
      expect(await move()).toMatchObject({
        items: [{ outcome: "moved", after: { engineKind: "llm_judge" } }],
      });
      const after = [await call(door), await call(door, { data: FRENCH_REPLY })];

      for (const [dutch, french] of [before, after]) {
        expect(dutch).toMatchObject({ status: "processed", passed: false });
        expect(french).toMatchObject({ status: "processed", passed: true });
      }
    },
  );
});

describe("a saved check the upgrade moved to a judge, called without a text", () => {
  const door = "evaluations/evaluators/french";
  const BOTH = { output: "It ships today.", expected_output: "It ships today." };
  const calledTwice = async ({
    evaluatorType,
    data,
  }: {
    evaluatorType: string;
    data: Record<string, unknown>;
  }) => {
    const { call, move, asked } = await doorOver({
      config: { evaluatorType },
      isEditorOn: true,
      hasAzureKeys: true,
    });
    const before = await call(door, { data });
    const askedBefore = asked.length;
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });
    const after = await call(door, { data });
    return { before, after, askedBefore, asked };
  };

  /** @scenario "A moved check still requires the fields it required before" */
  it.each([
    ["langevals/llm_answer_match", { output: "Yes." }, "expected_output"],
    ["langevals/llm_answer_match", { output: "Yes.", expected_output: "" }, "expected_output"],
    ["langevals/llm_answer_match", { input: "Hi", expected_output: "Yes." }, "output"],
    ["ragas/bleu_score", { output: "Yes." }, "expected_output"],
    ["ragas/rouge_score", { expected_output: "Yes." }, "output"],
    [LANGUAGE_DETECTION, { input: "Hi" }, "output"],
    ["langevals/off_topic", { output: "Yes." }, "input"],
    ["langevals/sentiment", {}, "input"],
    ["azure/jailbreak", { output: "Yes." }, "input"],
    ["azure/prompt_injection", { contexts: ["A page."] }, "input"],
  ])("%s with %j is refused as before, naming %s", async (evaluatorType, data, field) => {
    const { before, after, asked } = await calledTwice({ evaluatorType, data });

    expect(before).toMatchObject({
      error: expect.stringMatching(new RegExp(`^${field} is required for .+ evaluator$`)),
      kind: "evaluator_missing_field",
    });
    expect(after).toEqual(before);
    expect(asked).toEqual([]);
  });

  /** @scenario "A moved check still skips a run it has nothing to read for" */
  it.each([
    ["langevals/similarity", { input: "Hi", expected_output: "Yes." }],
    ["langevals/competitor_llm", { expected_output: "Yes." }],
    ["langevals/competitor_llm_function_call", {}],
    ["azure/content_safety", {}],
    [LANGUAGE_DETECTION, { output: "Yes." }],
  ])("%s with %j is skipped as before", async (evaluatorType, data) => {
    const { before, after, asked } = await calledTwice({ evaluatorType, data });

    expect(before).toMatchObject({ status: "skipped" });
    expect(asked).toEqual([]);
    expect(after).toMatchObject({ status: "skipped" });
  });

  /** @scenario "A moved check still skips a run it has nothing to read for" */
  it.each([{ input: "Hi" }, { conversation: [] }, { conversation: [{ input: "" }] }])(
    "a query resolution is skipped with no turn to read: %j",
    async (data) => {
      const evaluatorType = "langevals/query_resolution";
      const { before, after, asked } = await calledTwice({ evaluatorType, data });

      const skipped = { status: "skipped", details: "Skipped: the conversation is empty." };
      expect([before, after]).toEqual([skipped, skipped]);
      expect(asked).toEqual([]);
    },
  );

  /** @scenario "A moved check still requires the fields it required before" */
  it("blocks as a guardrail, naming the field, and asks no judge", async () => {
    const { call, move, asked } = await doorOver({
      config: { evaluatorType: "langevals/llm_answer_match" },
      isBlocking: true,
    });
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });

    expect(await call("guardrails/evaluators/french", { data: { output: "Yes." } })).toMatchObject({
      status: "error",
      passed: false,
      details: expect.stringContaining("expected_output is required for French evaluator"),
    });
    expect(asked).toEqual([]);
  });

  const incomplete = [
    [LANGUAGE_DETECTION, { input: "Hi" }],
    ["langevals/sentiment", {}],
    ["langevals/llm_answer_match", { output: "Yes." }],
    ["ragas/bleu_score", { output: "Yes." }],
  ] as const;
  /** With what each of them answered by its old id while the editor is off. */
  const asBefore = [
    ...incomplete.map(
      ([type, data]) => [type, data, { kind: "evaluator_missing_field" }, 0] as const,
    ),
    ["ragas/rouge_score", { output: "" }, { kind: "evaluator_missing_field" }, 0],
    [LANGUAGE_DETECTION, { output: "Yes." }, { status: "skipped", passed: false }, 0],
    ["langevals/similarity", { input: "Hi" }, { status: "skipped", passed: true }, 0],
    ["langevals/query_resolution", { conversation: [] }, { status: "skipped", passed: true }, 0],
    ["azure/content_safety", {}, { status: "skipped", passed: true }, 0],
    ["langevals/competitor_llm", { input: "Hi" }, { status: "processed" }, 1],
  ] as const;

  /** @scenario "With the new editor off a moved check ends a run that lacks a field as before" */
  it.each(asBefore)("%s with %j guards as before", async (evaluatorType, data, answer, judged) => {
    const setUp = { config: { evaluatorType }, isEditorOn: false, hasAzureKeys: true };
    const { call, move, asked } = await doorOver(setUp);
    const answers = async () => [
      await call("guardrails/evaluators/french", { data }),
      await call(door, { data }),
    ];
    const before = await answers();
    const askedBefore = asked.splice(0);
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });

    expect(before[0]).toMatchObject(answer);
    // By its old id a judged answer names the judge that ran; a saved judge does not need to.
    const withoutJudge = JSON.parse(JSON.stringify(before).replace(/Ran as \S+ on \S+\. /g, ""));
    expect(await answers()).toEqual(withoutJudge);
    expect(asked).toEqual(askedBefore);
    expect(asked).toHaveLength(2 * judged);
  });

  // Moderation never ran here without a service of its own, so it does not move.
  const setUpTypes = retiredEvaluatorTypes().filter((type) => type !== "openai/moderation");
  const EVERY_TEXT = {
    input: "Hi",
    output: "Yes.",
    expected_output: "Yes.",
    contexts: ["A page."],
    conversation: [{ input: "Hi", output: "Yes." }],
  };
  /** @scenario "With the new editor off a guardrail on a moved check whose judge fails answers as before" */
  it.each([
    ...setUpTypes.map((type) => [type, {}] as const),
    [LANGUAGE_DETECTION, FRENCH] as const,
  ])("%s with %j guards as before when it is not judged", async (type, settings) => {
    const config = { evaluatorType: type, settings };
    const setUp = { config, isEditorOn: false, hasAzureKeys: true, isJudgeDown: true };
    const { call, move, asked } = await doorOver(setUp);
    const blankTexts = { input: " ", output: " ", expected_output: " " };
    const blank = { ...blankTexts, contexts: [], conversation: [] };
    const answers = async () => [
      await call("guardrails/evaluators/french", { data: EVERY_TEXT }),
      await call("guardrails/evaluators/french", { data: blank }),
      await call(door, { data: EVERY_TEXT }),
    ];
    const before = await answers();
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });

    const passed = type !== LANGUAGE_DETECTION;
    expect(before.slice(0, 2)).toMatchObject([{ status: "error", passed }, { passed }]);
    expect(await answers()).toEqual(before);
    expect(asked.length).toBeGreaterThan(0);
  });

  /** @scenario "With the new editor off a guardrail on a moved check whose judge fails answers as before" */
  it("passes an edited language check whose judge fails, as any judge", async () => {
    const setUp = { isEditorOn: false, isJudgeDown: true };
    const { call, move } = await doorOver(setUp);
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });
    const settings = { prompt: "Is {{output}} polite?" };

    expect(
      await call("guardrails/evaluators/french", { data: EVERY_TEXT, settings }),
    ).toMatchObject({ status: "error", passed: true });
  });

  /** @scenario "A moved check still requires the fields it required before" */
  it.each(incomplete)("%s with %j blocks with the editor on", async (evaluatorType, data) => {
    const setUp = { config: { evaluatorType }, isSaas: false, isEditorOn: true };
    const { call, move, asked } = await doorOver(setUp);
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });

    expect(await call("guardrails/evaluators/french", { data })).toMatchObject({
      passed: false,
      details: expect.stringContaining("is required for French evaluator"),
    });
    expect(asked).toEqual([]);
  });

  /** @scenario "A moved check still requires the fields it required before" */
  it("asks the judge once it has every field", async () => {
    const evaluatorType = "langevals/llm_answer_match";
    const { after, askedBefore, asked } = await calledTwice({ evaluatorType, data: BOTH });

    expect(after).toMatchObject({ status: "processed" });
    expect(asked).toHaveLength(askedBefore + 1);
  });
});
