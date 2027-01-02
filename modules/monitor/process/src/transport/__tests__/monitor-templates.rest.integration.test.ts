/**
 * @vitest-environment node
 * Turning evaluator templates on over `/api/monitors`, against the real evaluator module: what
 * each template becomes, the refusals that create nothing, and the span names listed for a slot.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import {
  LANGWATCH_WRITTEN_MODEL_ID,
  type ModelProviderApi,
  type ModelProviderWithServedModels,
  type ModelSaveWarning,
  ModelShutDownError,
} from "@langwatch/model-provider-contract";
import { monitorQueryLevelOf } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { errorCodeOf, mountMonitorRest, TEST_PROJECT } from "./monitor-rest.harness.ts";

const APPLY = "/api/monitors/templates/apply";
const STOPPED = "openai/gpt-5";
const STOPS_SOON = "openai/gpt-5.4-nano";
const WARNING: ModelSaveWarning = {
  code: "model_shutting_down",
  message: "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
  model: STOPS_SOON,
  shutDownOn: "2027-04-01",
};

/** The aliases a statement selects, as analytics would describe them. */
function selectionsOf(
  sql: string,
): { text: string; alias: string | null; appFunction: string | null }[] {
  const head = sql.split(/\bFROM\b/)[0] ?? "";
  const aliases = [...head.matchAll(/\bAS\s+(\w+)/g)].map((match) => match[1]!);
  const bare = ["TraceId", ...(/\bConversationId\b/.test(head) ? ["ConversationId"] : [])];
  return [
    ...bare.map((text) => ({ text, alias: null, appFunction: null })),
    ...aliases.map((alias) => ({ text: `... AS ${alias}`, alias, appFunction: null })),
  ];
}

/** Analytics accepting every template statement, and answering span names for the project. */
function analyticsWith(spanRows: Record<string, unknown>[] | "unreadable" = []): {
  analytics: AnalyticsApi;
  statements: string[];
} {
  const statements: string[] = [];
  const analytics = createApiFixture<AnalyticsApi>({
    describeLangWatchQLStatement: async ({ sql }) => {
      statements.push(sql);
      return {
        valid: true,
        view: /\bFROM\s+conversations\b/.test(sql) ? "conversations" : "traces",
        conditions: [],
        selections: selectionsOf(sql),
        parameters: [],
        hasLimit: false,
      };
    },
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "lwql-key" }),
    resolveProjectProtections: async () => ({ catalogue: { permissions: [] } }),
    executeLangWatchQL: async () => {
      if (spanRows === "unreadable") throw new Error("ClickHouse is not answering");
      return {
        columns: [],
        rows: spanRows,
        statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: spanRows.length },
        diagnostics: [],
        followsTimeWindow: false,
        followsGranularity: false,
      };
    },
  });
  return { analytics, statements };
}

/** The evaluator API with its `at`-th create refused, as a reached evaluator cap would. */
function refusingCreate({ api, at }: { api: EvaluatorApi; at?: number }): EvaluatorApi {
  if (at === undefined) return api;
  let calls = 0;
  return new Proxy(api, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      if (property !== "create") return value.bind(target);
      return (input: Parameters<EvaluatorApi["create"]>[0]) => {
        calls += 1;
        if (calls === at) throw new Error("The evaluator cap is reached");
        return target.create(input);
      };
    },
  });
}

/** A stored provider row, on, with nothing customised unless given. */
function providerRow(
  over: Partial<ModelProviderWithServedModels> & { provider: string },
): ModelProviderWithServedModels {
  return {
    id: `provider-${over.provider}`,
    organizationId: "organization-1",
    name: over.provider,
    enabled: true,
    routingHandle: null,
    scopes: [{ scopeType: "PROJECT", scopeId: TEST_PROJECT.id }],
    customKeys: null,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    isSystem: false,
    embeddingsUnsupported: false,
    servedModels: null,
    ...over,
  };
}

function mount(
  options: {
    editor?: boolean;
    holds?: (permission: string) => boolean;
    spanRows?: Record<string, unknown>[] | "unreadable";
    /** The create call, counted from 1, that is refused as if the evaluator cap were reached. */
    refuseCreate?: number;
    /** The project's model providers; OpenAI alone when absent. */
    providers?: ModelProviderWithServedModels[];
  } = {},
) {
  const providers = options.providers ?? [providerRow({ provider: "openai" })];
  const evaluators: EvaluatorApi = refusingCreate({
    api: evaluatorOverMemory({
      enabledFlags: options.editor === false ? [] : ["release_online_evaluations_editor"],
    }),
    at: options.refuseCreate,
  });
  const { analytics } = analyticsWith(options.spanRows);
  const api = mountMonitorRest({
    onlineEvaluationsEditor: options.editor ?? true,
    holds: options.holds,
    analytics,
    evaluatorApi: evaluators,
    modelProviders: createApiFixture<ModelProviderApi>({
      findResolvedDefault: async () => null,
      listForProjectWithServedModels: async () => providers,
      checkModelsForSave: async ({ models }) => {
        if (models.includes(STOPPED)) {
          throw new ModelShutDownError({
            message: "GPT-5 shut down on 11 December 2026. Pick another model.",
            model: STOPPED,
            shutDownOn: "2026-12-11",
          });
        }
        return models.includes(STOPS_SOON) ? [WARNING] : [];
      },
    }),
  });
  const evaluatorsOf = (): Promise<Evaluator[]> =>
    evaluators.getAll({ projectId: TEST_PROJECT.id });
  return { api, evaluators, evaluatorsOf };
}

type Applied = {
  created: { templateId: string; monitorId: string; evaluatorId: string; name: string }[];
};

describe("turning evaluator templates on over REST", () => {
  describe("when a member turns on three templates at once", () => {
    /** @scenario "Turn on creates an evaluator and an online evaluation per template" */
    it("creates an evaluator recording each template and an enabled online evaluation running it", async () => {
      const { api, evaluatorsOf } = mount();

      const response = await api.post(APPLY, {
        templates: [
          { templateId: "task-resolved" },
          { templateId: "caller-frustration" },
          { templateId: "prompt-injection" },
        ],
      });

      expect(response.status).toBe(201);
      const body: Applied = await response.json();
      expect(body.created.map((one) => one.templateId)).toEqual([
        "task-resolved",
        "caller-frustration",
        "prompt-injection",
      ]);
      const evaluators = await evaluatorsOf();
      expect(evaluators).toHaveLength(3);
      for (const evaluator of evaluators) {
        expect(evaluator.templateId).toEqual(expect.any(String));
        expect(evaluator.templateVersion).toBe(2);
      }
      const monitors = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(monitors).toHaveLength(3);
      for (const created of body.created) {
        const monitor = monitors.find((one) => one.id === created.monitorId);
        expect(monitor).toMatchObject({
          enabled: true,
          evaluatorId: created.evaluatorId,
          sample: 1,
          dailyCapUsd: 1,
        });
      }
      expect(monitors.find((one) => one.id === body.created[2]!.monitorId)?.level).toBe("trace");
    });
  });

  describe("when a request names the model its judges run on", () => {
    const templates = [{ templateId: "false-success-claim" }];

    /** @scenario Turning templates on checks the models the request names */
    it("refuses one that was shut down, and creates nothing", async () => {
      const { api, evaluatorsOf } = mount();

      const response = await api.post(APPLY, { templates, models: { llmJudge: STOPPED } });

      expect(response.status).toBe(422);
      await expect(errorCodeOf(response)).resolves.toBe("model_shut_down");
      await expect(evaluatorsOf()).resolves.toEqual([]);
      await expect(api.repository.findAll({ projectId: TEST_PROJECT.id })).resolves.toEqual([]);
    });

    /** @scenario Turning templates on checks the models the request names */
    it("turns them on with one that stops soon, and carries the warning", async () => {
      const { api } = mount();

      const response = await api.post(APPLY, { templates, models: { llmJudge: STOPS_SOON } });

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        created: [{ templateId: "false-success-claim" }],
        warnings: [WARNING],
      });
    });
  });

  describe("when a request names a template that is out of the gallery", () => {
    /** @scenario "A template taken out of the gallery is still turned on by its id" */
    it("turns it on beside a listed one", async () => {
      const { api } = mount();

      const response = await api.post(APPLY, {
        templates: [{ templateId: "false-success-claim" }, { templateId: "task-resolved" }],
      });

      expect(response.status).toBe(201);
      const body: Applied = await response.json();
      expect(body.created.map((one) => one.templateId)).toEqual([
        "false-success-claim",
        "task-resolved",
      ]);
    });
  });

  describe("when a member turns on a conversation-level template", () => {
    /** @scenario "A conversation-level template turns on with the default end rule" */
    it("runs it at conversation level, ending on the attribute or 30 quiet minutes", async () => {
      const { api } = mount();

      const body: Applied = await (
        await api.post(APPLY, { templates: [{ templateId: "task-resolved" }] })
      ).json();

      const monitor: { level: string; endRule: unknown } = await (
        await api.get(`/api/monitors/${body.created[0]!.monitorId}`)
      ).json();
      expect(monitorQueryLevelOf(monitor.level)).toBe("conversation");
      expect(monitor.endRule).toEqual({
        onEndedAttribute: true,
        alsoEndsWhen: null,
        quietMinutes: 30,
      });
    });
  });

  describe("when a member turns on a safety template", () => {
    /** @scenario "A safety template turns on judging with the decision model" */
    it("judges on LangWatch's decision model unless the request names another", async () => {
      const { api, evaluatorsOf } = mount();

      const notDecision = await api.post(APPLY, {
        templates: [{ templateId: "harmful-content" }],
        models: { decision: "openai/gpt-5-mini" },
      });
      expect(notDecision.status).toBe(422);
      expect(await evaluatorsOf()).toEqual([]);

      await api.post(APPLY, { templates: [{ templateId: "harmful-content" }] });
      await api.post(APPLY, {
        templates: [{ templateId: "harmful-content" }],
        models: { decision: "cloudflare/decisions:clef" },
      });

      const models = (await evaluatorsOf())
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map(
          (evaluator) => (evaluator.config as { settings?: { model?: string } }).settings?.model,
        );
      expect(models).toEqual([LANGWATCH_WRITTEN_MODEL_ID, "cloudflare/decisions:clef"]);
      expect((await evaluatorsOf()).map((evaluator) => evaluator.name).toSorted()).toEqual([
        "Harmful content",
        "Harmful content (2)",
      ]);
    });
  });

  describe("when the project's only provider is not OpenAI", () => {
    /** @scenario "Turn on judges with a model the project can call" */
    it.each([
      { providers: [providerRow({ provider: "anthropic" })], model: /^anthropic\// },
      {
        providers: [
          providerRow({
            provider: "azure",
            customModels: [{ id: "judge-deployment", label: "Judge", type: "chat" }],
          }),
        ],
        model: /^azure\/judge-deployment$/,
      },
    ])("judges with a model of its own provider, $model", async ({ providers, model }) => {
      const { api, evaluatorsOf } = mount({ providers });

      const response = await api.post(APPLY, {
        templates: [{ templateId: "false-success-claim" }],
      });

      expect(response.status).toBe(201);
      const [evaluator] = await evaluatorsOf();
      expect(evaluator?.config).toMatchObject({
        settings: { model: expect.stringMatching(model) },
      });
    });
  });

  describe("when the project has no model provider", () => {
    /** @scenario "Turn on asks for a model provider when an LLM judge has none" */
    it("refuses an LLM judge before anything is created, and turns on the others", async () => {
      const { api, evaluatorsOf } = mount({ providers: [] });

      const refused = await api.post(APPLY, {
        templates: [{ templateId: "prompt-injection" }, { templateId: "false-success-claim" }],
      });
      expect(await errorCodeOf(refused)).toBe("model_not_configured");
      expect(await evaluatorsOf()).toEqual([]);
      expect(await api.repository.findAll({ projectId: TEST_PROJECT.id })).toEqual([]);

      const alone = await api.post(APPLY, { templates: [{ templateId: "prompt-injection" }] });
      expect(alone.status).toBe(201);
    });
  });

  describe("when a member turns on a template that reads a span, naming it", () => {
    /** @scenario "A template that needs a span turns on with the span named" */
    it("saves a query reading that span", async () => {
      const { api } = mount();

      const response = await api.post(APPLY, {
        templates: [{ templateId: "confirmation-code-matches", span: "book_appointment" }],
      });

      expect(response.status).toBe(201);
      const [monitor] = await api.repository.findAll({ projectId: TEST_PROJECT.id });
      expect(monitor?.query).toContain("'book_appointment'");
      expect(monitor?.query).not.toContain("{{slot:span}}");
    });
  });

  describe("when a member turns on a template that reads a span without naming one", () => {
    /** @scenario "A template that needs a span is refused without one" */
    it("answers 422 monitor_template_needs_span and creates nothing", async () => {
      const { api, evaluatorsOf } = mount();

      const response = await api.post(APPLY, {
        templates: [{ templateId: "task-resolved" }, { templateId: "confirmation-code-matches" }],
      });

      expect(response.status).toBe(422);
      expect(await errorCodeOf(response)).toBe("monitor_template_needs_span");
      expect(await evaluatorsOf()).toEqual([]);
      expect(await api.repository.findAll({ projectId: TEST_PROJECT.id })).toEqual([]);
    });
  });

  describe("when a member turns on a template id no template carries", () => {
    /** @scenario "An unknown template is refused before anything is created" */
    it("answers 404 evaluator_template_not_found and creates nothing", async () => {
      const { api, evaluatorsOf } = mount();

      const response = await api.post(APPLY, {
        templates: [{ templateId: "task-resolved" }, { templateId: "no-such-template" }],
      });

      expect(response.status).toBe(404);
      expect(await errorCodeOf(response)).toBe("evaluator_template_not_found");
      expect(await evaluatorsOf()).toEqual([]);
      expect(await api.repository.findAll({ projectId: TEST_PROJECT.id })).toEqual([]);
    });
  });

  describe("when the second of two templates is refused while it is created", () => {
    /** @scenario "A template refused while turning on undoes the ones before it" */
    it("returns the refusal and removes the first template's online evaluation and evaluator", async () => {
      const { api, evaluatorsOf } = mount({ refuseCreate: 2 });

      const response = await api.post(APPLY, {
        templates: [{ templateId: "task-resolved" }, { templateId: "prompt-injection" }],
      });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await api.repository.findAll({ projectId: TEST_PROJECT.id })).toEqual([]);
      expect((await evaluatorsOf()).filter((one) => one.archivedAt === null)).toEqual([]);
    });
  });

  describe("when the project does not have release_online_evaluations_editor", () => {
    /** @scenario "Turning on templates is refused with the editor flag off" */
    it("answers 403 monitor_templates_not_enabled, for the span names too", async () => {
      const { api, evaluatorsOf } = mount({ editor: false });

      const response = await api.post(APPLY, { templates: [{ templateId: "task-resolved" }] });

      expect(response.status).toBe(403);
      expect(await errorCodeOf(response)).toBe("monitor_templates_not_enabled");
      expect(await evaluatorsOf()).toEqual([]);
      const spanNames = await api.get("/api/monitors/template-span-names");
      expect(spanNames.status).toBe(403);
    });
  });

  describe("when the member lacks evaluations:create", () => {
    /** @scenario "Turning on templates needs evaluations:create" */
    it("answers 403 and creates nothing", async () => {
      const { api, evaluatorsOf } = mount({
        holds: (permission) => permission !== "evaluations:create",
      });

      const response = await api.post(APPLY, { templates: [{ templateId: "task-resolved" }] });

      expect(response.status).toBe(403);
      expect(await evaluatorsOf()).toEqual([]);
    });
  });

  describe("when the span names for a template slot are asked for", () => {
    /** @scenario "The span names a project sent are listed for the slot" */
    it("lists the tool span names the project sent, most sent first", async () => {
      const { api } = mount({
        spanRows: [
          { name: "book_appointment", count: "12" },
          { name: "cancel_appointment", count: "3" },
        ],
      });

      const response = await api.get("/api/monitors/template-span-names");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        names: [
          { name: "book_appointment", count: 12 },
          { name: "cancel_appointment", count: 3 },
        ],
      });
    });
  });

  describe("when the span names cannot be read", () => {
    /** @scenario "A failed span name read is an error, not an empty list" */
    it("answers an error, so the editor offers Retry instead of claiming no spans", async () => {
      const { api } = mount({ spanRows: "unreadable" });

      const response = await api.get("/api/monitors/template-span-names");

      expect(response.status).toBeGreaterThanOrEqual(500);
    });
  });
});
