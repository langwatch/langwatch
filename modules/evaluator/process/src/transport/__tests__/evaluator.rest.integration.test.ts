/**
 * @vitest-environment node
 * The `/api/evaluators` family over the runtime a process mounts it on:
 * addresses, statuses and bodies the public API has answered since it
 * shipped, against a stubbed application.
 */
import {
  bindMiddlewareContext,
  createRestRuntime,
  projectRequestContext,
  canonicalErrorResponse,
  recordProjectCredential,
} from "@langwatch/api/rest";
import type { RestResolvedProjectCredential } from "@langwatch/authorization";
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  AVAILABLE_EVALUATORS,
  LANGUAGE_DETECTION,
  QUERY_EVALUATOR_TYPE,
  type Evaluator,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { createEvaluatorRest } from "../evaluator.rest.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");

class PermissionDeniedTestError extends HandledError {
  constructor() {
    super("permission_denied", "Missing permission", { httpStatus: 403 });
  }
}

/** The caller every write names: the project key, since it has no owning user. */
const KEY_CALLER = { type: "api_key", id: "project-key-1" } as const;

/** A project key with no owning user: the door answers no actor for it. */
const PROJECT_KEY: RestResolvedProjectCredential = {
  type: "apiKey",
  apiKeyId: "project-key-1",
  userId: null,
  organizationId: "organization-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project: {
    id: "project-1",
    name: "Project one",
    slug: "project-one",
    teamId: "team-1",
    organizationId: "organization-1",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  },
};

const evaluator: Evaluator = {
  id: "evaluator_1",
  projectId: "project-1",
  name: "Original Name",
  slug: "original-name",
  type: "evaluator",
  config: { evaluatorType: "langevals/exact_match", settings: {} },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

/** What the read routes answer with: the row plus its computed fields. */
const enriched = { ...evaluator, fields: [], outputFields: [] };

function buildApi(overrides: Partial<EvaluatorApi> = {}, denied?: string) {
  const mocks = {
    getAllWithFields: vi.fn(async () => [enriched]),
    findByIdOrSlugWithFields: vi.fn(async () => enriched),
    findById: vi.fn(async () => evaluator),
    createWithResolvedDefaults: vi.fn(async () => evaluator),
    update: vi.fn(async () => evaluator),
    archive: vi.fn(async () => evaluator),
    ...overrides,
  };
  const stub = createApiFixture<EvaluatorApi>({
    platformUrl: ({ projectSlug, path }: { projectSlug: string; path: string }) =>
      `https://app.langwatch.test/${projectSlug}${path}`,
    ...mocks,
  });

  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: {
      authenticate: ({ permission, request }) => {
        if (permission === denied) throw new PermissionDeniedTestError();
        recordProjectCredential(request, PROJECT_KEY);
        return { actor: null, scope: { tier: "project", id: "project-1" } as const };
      },
    },
  });
  const hono = runtime.mount(createEvaluatorRest().router(), {
    app: () => stub,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: "project-one",
        viewerUserId: null,
        actorId: "project-key-1",
      })),
    ],
  });

  return { hono, mocks };
}

const jsonHeaders = { "content-type": "application/json" };

type MountedFamily = ReturnType<typeof buildApi>["hono"];

const request = (hono: MountedFamily, path: string, init?: RequestInit) =>
  hono.fetch(new Request(`http://api.test${path}`, init));

const post = (hono: MountedFamily, body: unknown) =>
  request(hono, "/api/evaluators", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });

const put = (hono: MountedFamily, body: unknown) =>
  request(hono, "/api/evaluators/evaluator_1", {
    method: "PUT",
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });

describe("the evaluators REST family", () => {
  describe("given the dated addressing every route inherits", () => {
    it("answers at the bare path, the dated path and latest alike", async () => {
      const { hono } = buildApi();

      const answered = await Promise.all(
        [
          "/api/evaluators",
          "/api/v1/evaluators",
          "/api/evaluators/2026-08-07",
          "/api/v1/evaluators/2026-08-07",
          "/api/evaluators/latest",
          "/api/v1/evaluators/latest",
        ].map(async (path) => [path, (await request(hono, path)).status] as const),
      );

      expect(answered.filter(([, status]) => status !== 200)).toEqual([]);
    });
  });

  describe("when the project's evaluators are listed", () => {
    /** @scenario A code evaluator's platform link opens the code editor */
    it("publishes each one with the address its editor opens at", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators");

      expect(response.status).toBe(200);
      expect(mocks.getAllWithFields).toHaveBeenCalledWith({ projectId: "project-1" });
      await expect(response.json()).resolves.toMatchObject([
        {
          id: "evaluator_1",
          platformUrl:
            "https://app.langwatch.test/project-one/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=evaluator_1",
        },
      ]);
    });
  });

  describe("when one evaluator is read", () => {
    it("asks for it by whichever identifier the caller sent", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators/original-name");

      expect(response.status).toBe(200);
      expect(mocks.findByIdOrSlugWithFields).toHaveBeenCalledWith({
        idOrSlug: "original-name",
        projectId: "project-1",
      });
      await expect(response.json()).resolves.toMatchObject({
        id: "evaluator_1",
        platformUrl:
          "https://app.langwatch.test/project-one/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=evaluator_1",
      });
    });

    /** @scenario "DELETE /api/evaluators/:id archives an evaluator" */
    it("answers 404 when the project has no evaluator by that name", async () => {
      const { hono } = buildApi({ findByIdOrSlugWithFields: vi.fn(async () => void 0) });

      const response = await request(hono, "/api/evaluators/ghost");

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({ code: "evaluator_not_found" });
    });
  });

  describe("when an evaluator is updated", () => {
    /** @scenario "PUT /api/evaluators/:id updates an evaluator" */
    it("sends only the fields the caller named", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators/evaluator_1", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Updated Name" }),
      });

      expect(response.status).toBe(200);
      expect(mocks.update).toHaveBeenCalledWith({
        id: "evaluator_1",
        projectId: "project-1",
        data: { name: "Updated Name" },
        caller: KEY_CALLER,
      });
    });

    /** @scenario Updated settings take effect and the evaluator type is unchanged */
    it("keeps the canonical config shape on a settings-only update", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators/evaluator_1", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({
          config: { settings: { model: "openai/gpt-5-mini", prompt: "Judge it" } },
        }),
      });

      expect(response.status).toBe(200);
      // The stored `evaluatorType` survives a body that never mentioned it.
      expect(mocks.update).toHaveBeenCalledWith({
        id: "evaluator_1",
        projectId: "project-1",
        data: {
          config: {
            evaluatorType: "langevals/exact_match",
            settings: { model: "openai/gpt-5-mini", prompt: "Judge it" },
          },
        },
        caller: KEY_CALLER,
      });
    });

    /** @scenario "PUT /api/evaluators/:id updates an evaluator" */
    it("refuses a body that changes the evaluator's type", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators/evaluator_1", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({ config: { evaluatorType: "openai/moderation" } }),
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        code: "evaluator_type_immutable",
        message: expect.stringContaining("evaluatorType cannot be changed"),
      });
      expect(mocks.update).not.toHaveBeenCalled();
    });

    it("accepts a body that repeats the type it already has", async () => {
      const { hono } = buildApi();

      const response = await request(hono, "/api/evaluators/evaluator_1", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({
          config: { evaluatorType: "langevals/exact_match", settings: { newSetting: true } },
        }),
      });

      expect(response.status).toBe(200);
    });

    it("answers 404 without writing when the project has no such evaluator", async () => {
      const { hono, mocks } = buildApi({ findById: vi.fn(async () => void 0) });

      const response = await request(hono, "/api/evaluators/nonexistent-id", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({ name: "Updated Name" }),
      });

      expect(response.status).toBe(404);
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });

  describe("when an evaluator is archived", () => {
    /** @scenario "DELETE /api/evaluators/:id archives an evaluator" */
    it("archives it and answers success", async () => {
      const { hono, mocks } = buildApi();

      const response = await request(hono, "/api/evaluators/evaluator_1", { method: "DELETE" });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true });
      expect(mocks.archive).toHaveBeenCalledWith({
        id: "evaluator_1",
        projectId: "project-1",
        caller: KEY_CALLER,
      });
    });

    it("answers 404 without archiving when the project has no such evaluator", async () => {
      const { hono, mocks } = buildApi({ findById: vi.fn(async () => void 0) });

      const response = await request(hono, "/api/evaluators/nonexistent-id", { method: "DELETE" });

      expect(response.status).toBe(404);
      expect(mocks.archive).not.toHaveBeenCalled();
    });
  });

  describe("when a create names a type the catalog does not have", () => {
    const staleSlug = {
      name: "quick-relevancy",
      // The catalog's current name is `ragas/response_relevancy`; an agent
      // reached for the old one and got a rejection it could not act on.
      config: { evaluatorType: "ragas/answer_relevancy" },
    };

    /** @scenario Unknown evaluator type is rejected naming the exact field */
    it("answers 422 validation_error naming config.evaluatorType, not the whole config", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, staleSlug);

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: ["config.evaluatorType"] },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    /** @scenario The rejection lists every type that would have been accepted */
    it("carries every accepted evaluator type as the reason's meta.expected", async () => {
      const { hono } = buildApi();

      const body = (await (await post(hono, staleSlug)).json()) as {
        meta: { reasons: { code: string; meta: Record<string, unknown> }[] };
      };
      const [reason] = body.meta.reasons;

      expect(reason?.code).toBe("schema_failure");
      expect(reason?.meta.field).toBe("config.evaluatorType");
      expect(reason?.meta.expected).toEqual(
        [
          ...Object.keys(AVAILABLE_EVALUATORS),
          QUERY_EVALUATOR_TYPE,
          AGENT_JUDGE_EVALUATOR_TYPE,
        ].toSorted(),
      );
      expect(reason?.meta.received).toBe("ragas/answer_relevancy");
    });

    /** @scenario "A retired evaluator cannot be saved as a new one" */
    it("names the template to use for a retired type", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "French only",
        config: { evaluatorType: LANGUAGE_DETECTION },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { reasons: [{ message: expect.stringContaining("Replies in the right language") }] },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    /** @scenario The rejection lists every type that would have been accepted */
    it("names the current ragas slug that replaces the stale one", async () => {
      const { hono } = buildApi();

      const body = (await (await post(hono, staleSlug)).json()) as {
        meta: { reasons: { meta: { expected: string[] } }[] };
      };

      expect(body.meta.reasons[0]?.meta.expected).toContain("ragas/response_relevancy");
    });

    /** @scenario The accepted types stay out of the prose message */
    it("keeps the accepted types out of the prose message", async () => {
      const { hono } = buildApi();

      const body = (await (await post(hono, staleSlug)).json()) as {
        meta: { reasons: { meta: { message: string } }[] };
      };

      expect(body.meta.reasons[0]?.meta.message).not.toContain("ragas/response_relevancy");
    });
  });

  describe("when a create names no type at all", () => {
    it("still rejects with the field requirement it always had", async () => {
      const { hono } = buildApi();

      const response = await post(hono, { name: "quick-relevancy", config: {} });

      expect(response.status).toBe(422);
      const body = (await response.json()) as {
        code: string;
        meta: { reasons: { meta: { message: string } }[] };
      };
      expect(body.code).toBe("validation_error");
      expect(body.meta.reasons[0]?.meta.message).toContain("evaluatorType");
    });
  });

  describe("when a create names a type the catalog does have", () => {
    /** @scenario A create that names no type still makes a built-in evaluator */
    it("passes the body through to the application as a built-in evaluator", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "quick-relevancy",
        config: { evaluatorType: "ragas/response_relevancy" },
      });

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "quick-relevancy",
        type: "evaluator",
        config: { evaluatorType: "ragas/response_relevancy" },
        caller: KEY_CALLER,
      });
    });

    it("accepts the platform's native evaluators, not only the langevals catalog", async () => {
      const { hono } = buildApi();

      const response = await post(hono, {
        name: "secrets-check",
        config: { evaluatorType: "langwatch/api_keys_and_secrets_detection" },
      });

      expect(response.status).toBe(200);
    });
  });

  describe("when a create names a custom code evaluator", () => {
    const program = {
      code: 'class Code:\n    def __call__(self, output: str):\n        return {"passed": True}\n',
      inputs: [{ identifier: "output", type: "str" }],
    };

    /** @scenario The REST create makes a custom code evaluator */
    it("hands the program to the application with no built-in type demanded", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, { name: "Exact", type: "code", config: program });

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "Exact",
        type: "code",
        config: program,
        caller: KEY_CALLER,
      });
    });

    /** @scenario The REST create makes a custom code evaluator */
    it("accepts the fixed result fields a read of a code evaluator returns", async () => {
      const { hono } = buildApi();

      const response = await post(hono, {
        name: "Exact",
        type: "code",
        config: { ...program, outputs: [{ identifier: "passed", type: "bool" }] },
      });

      expect(response.status).toBe(200);
    });

    /** @scenario A code evaluator's platform link opens the code editor */
    it("answers with a platformUrl that opens the code evaluator editor", async () => {
      const created: Evaluator = { ...evaluator, type: "code", config: program };
      const { hono } = buildApi({
        createWithResolvedDefaults: vi.fn(async () => created),
        findByIdOrSlugWithFields: vi.fn(async () => ({ ...created, fields: [], outputFields: [] })),
      });

      const response = await post(hono, { name: "Exact", type: "code", config: program });

      await expect(response.json()).resolves.toMatchObject({
        platformUrl:
          "https://app.langwatch.test/project-one/evaluators?drawer.open=codeEvaluatorEditor&drawer.evaluatorId=evaluator_1",
      });
    });

    /** @scenario The REST create refuses a code evaluator without a runnable program */
    it.each([
      ["config.code", { inputs: program.inputs }],
      ["config.inputs", { code: program.code }],
      ["config.inputs", { code: program.code, inputs: [] }],
    ])("answers 422 naming %s when the program is incomplete", async (field, config) => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, { name: "Exact", type: "code", config });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: expect.arrayContaining([field]) },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    /** @scenario The REST create refuses a code evaluator without a runnable program */
    it("answers 422 for a key a code evaluator does not carry", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "Exact",
        type: "code",
        config: { ...program, evaluatorType: "langevals/exact_match" },
      });

      expect(response.status).toBe(422);
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    /** @scenario The REST create refuses result fields outside the evaluator contract */
    it("answers 422 naming config.outputs for a result field outside the contract", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "Exact",
        type: "code",
        config: { ...program, outputs: [{ identifier: "confidence", type: "float" }] },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: expect.arrayContaining(["config.outputs"]) },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });
  });

  describe("when a create names a workflow evaluator", () => {
    /** @scenario The REST create makes an evaluator that wraps a workflow */
    it("hands the workflow to the application", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "Judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
      });

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith({
        projectId: "project-1",
        name: "Judge",
        type: "workflow",
        config: {},
        workflowId: "workflow_1",
        caller: KEY_CALLER,
      });
    });

    /** @scenario The REST create refuses a workflow evaluator without its workflow */
    it("answers 422 naming workflowId when none is given", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, { name: "Judge", type: "workflow", config: {} });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: ["workflowId"] },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    it("answers 422 naming workflowId when a built-in evaluator names one", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "Judge",
        config: { evaluatorType: "langevals/exact_match" },
        workflowId: "workflow_1",
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ meta: { fields: ["workflowId"] } });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });
  });

  describe("when a write says which answers of a judge fail", () => {
    const judge = {
      name: "Tone",
      config: {
        evaluatorType: "langevals/llm_category",
        settings: { categories: [{ name: "polite" }, { name: "rude" }] },
      },
      failOn: ["rude"],
      decisionAsks: {
        questions: [{ id: "refund", kind: "boolean", instructions: "Did they ask for a refund?" }],
      },
    };

    /** @scenario "The REST create saves the answers that fail a judge" */
    it("hands the failing answers and the extra questions to the application", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, judge);

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith({
        projectId: "project-1",
        type: "evaluator",
        caller: KEY_CALLER,
        ...judge,
      });
    });

    /** @scenario "The REST update changes the answers that fail a judge" */
    it("saves them, clears them on null and leaves them alone when absent", async () => {
      const { hono, mocks } = buildApi();
      const put = (body: unknown) =>
        request(hono, "/api/evaluators/evaluator_1", {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify(body),
        });

      const answered = [
        await put({ failOn: ["false"] }),
        await put({ failOn: null }),
        await put({ name: "Renamed" }),
      ];

      expect(answered.map((response) => response.status)).toEqual([200, 200, 200]);
      expect(mocks.update).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ failOn: ["false"] }),
      );
      expect(mocks.update).toHaveBeenNthCalledWith(2, expect.objectContaining({ failOn: null }));
      expect(mocks.update).toHaveBeenNthCalledWith(
        3,
        expect.not.objectContaining({ failOn: expect.anything() }),
      );
    });

    /** @scenario "The REST API refuses an empty list of failing answers" */
    it("answers 422 on failOn for an empty list, on a create and on an update", async () => {
      const { hono, mocks } = buildApi();

      for (const response of [
        await post(hono, { ...judge, failOn: [] }),
        await put(hono, { failOn: [] }),
      ]) {
        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "validation_error",
          meta: { fields: ["failOn"] },
        });
      }
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });

    /** @scenario "The REST read shows the answers that fail a judge" */
    it("answers the saved failing answers, and null where there are none", async () => {
      const engine = { kind: "llm_judge" as const, resultType: "category" as const };
      const read = async (row: typeof enriched) => {
        const { hono } = buildApi({ findByIdOrSlugWithFields: vi.fn(async () => row) });
        const response = await request(hono, "/api/evaluators/evaluator_1");
        return (await response.json()) as { failOn: unknown; engine?: unknown };
      };

      const saved = await read({ ...enriched, engine: { ...engine, failOn: ["rude"] } });
      const none = await read({ ...enriched, engine });

      expect(saved.failOn).toEqual(["rude"]);
      expect(saved).not.toHaveProperty("engine");
      expect(none.failOn).toBeNull();
    });

    /** @scenario "The REST read shows a decision model's extra questions and reason codes" */
    it("answers the saved questions as decisionAsks, and null where there are none", async () => {
      const read = async (row: typeof enriched) => {
        const { hono } = buildApi({ findByIdOrSlugWithFields: vi.fn(async () => row) });
        const response = await request(hono, "/api/evaluators/evaluator_1");
        return (await response.json()) as { decisionAsks: unknown };
      };
      const engine = {
        kind: "decision" as const,
        resultType: "pass_fail" as const,
        ...judge.decisionAsks,
      };

      const saved = await read({ ...enriched, engine } as typeof enriched);
      const none = await read(enriched);

      expect(saved.decisionAsks).toEqual(judge.decisionAsks);
      expect(none.decisionAsks).toBeNull();
    });

    /** @scenario "A stored question scored 0 to 100 keeps running, and only a save refuses it" */
    it("answers a stored 0 to 100 question as it is saved", async () => {
      const range = { min: 0, max: 100 };
      const questions = [{ id: "effort", kind: "score", instructions: "How much effort?", range }];
      const engine = { kind: "decision", resultType: "pass_fail", questions };
      const row = { ...enriched, engine } as typeof enriched;
      const { hono } = buildApi({ findByIdOrSlugWithFields: vi.fn(async () => row) });

      const response = await request(hono, "/api/evaluators/evaluator_1");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ decisionAsks: { questions } });
    });
  });

  describe("when a create names a deterministic evaluator", () => {
    /** @scenario "The REST create makes a deterministic evaluator" */
    it("hands the column it reads to the application", async () => {
      const { hono, mocks } = buildApi();
      const config = {
        evaluatorType: "langwatch/query",
        settings: { resultType: "matched", column: "is_long", failOnMatch: true },
      };

      const response = await post(hono, { name: "Long answers", config });

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith(
        expect.objectContaining({ type: "evaluator", config }),
      );
    });

    /** @scenario "The REST create refuses a deterministic setting it does not know" */
    it("answers 422 on config.settings and creates nothing", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, {
        name: "Long answers",
        config: { evaluatorType: "langwatch/query", settings: { colum: "is_long" } },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: ["config.settings"] },
      });
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
    });

    /** @scenario "The REST update refuses a deterministic setting it does not know" */
    it("answers the create's 422 on an update, and saves a valid one", async () => {
      const stored = {
        ...evaluator,
        config: {
          evaluatorType: "langwatch/query",
          settings: { resultType: "matched", column: "is_long" },
        },
      };
      const { hono, mocks } = buildApi({ findById: vi.fn(async () => stored) });

      const refused = await put(hono, { config: { settings: { colum: "is_long" } } });
      expect(refused.status).toBe(422);
      await expect(refused.json()).resolves.toMatchObject({
        code: "validation_error",
        meta: { fields: ["config.settings"] },
      });
      expect(mocks.update).not.toHaveBeenCalled();

      const settings = { resultType: "matched", column: "is_short", failOnMatch: true };
      expect((await put(hono, { config: { settings } })).status).toBe(200);
      expect(mocks.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { config: { evaluatorType: "langwatch/query", settings } },
        }),
      );
    });
  });

  describe("when a write names an agent judge", () => {
    const settings = {
      prompt: "Did the agent do what it said?",
      model: "openai/gpt-6-luna",
      resultType: "pass_fail",
      tools: ["spans", "lwql"],
    };
    const config = { evaluatorType: "langwatch/agent_judge", settings };

    /** @scenario "The REST create makes an agent judge" */
    it("hands its instructions, model and tools to the application", async () => {
      const { hono, mocks } = buildApi();

      const response = await post(hono, { name: "Kept its word", config });

      expect(response.status).toBe(200);
      expect(mocks.createWithResolvedDefaults).toHaveBeenCalledWith(
        expect.objectContaining({ type: "evaluator", config }),
      );
    });

    /** @scenario "The REST API refuses a tool an agent judge does not have" */
    it("answers 422 on a create and an update, and saves nothing", async () => {
      const { hono, mocks } = buildApi({ findById: vi.fn(async () => ({ ...evaluator, config })) });
      const refusedSettings = { ...settings, tools: ["run_code"] };

      const responses = [
        await post(hono, {
          name: "Kept its word",
          config: { ...config, settings: refusedSettings },
        }),
        await put(hono, { config: { settings: refusedSettings } }),
      ];

      for (const response of responses) {
        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toMatchObject({
          code: "validation_error",
          meta: { reasons: [{ message: expect.stringContaining('"spans", "lwql", "links"') }] },
        });
      }
      expect(mocks.createWithResolvedDefaults).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });

  describe("when a deploy label is read or moved", () => {
    /** @scenario "REST reads an evaluator by label or version" */
    it("hands the label and the address suffix to the application", async () => {
      const { hono, mocks } = buildApi();

      await request(hono, "/api/evaluators/original-name?label=production");
      await request(hono, "/api/evaluators/original-name:2");

      expect(mocks.findByIdOrSlugWithFields).toHaveBeenNthCalledWith(1, {
        idOrSlug: "original-name",
        projectId: "project-1",
        label: "production",
      });
      expect(mocks.findByIdOrSlugWithFields).toHaveBeenNthCalledWith(2, {
        idOrSlug: "original-name:2",
        projectId: "project-1",
      });
    });

    /** @scenario "Moving a label needs the deploy permission" */
    it("refuses a caller without evaluators:deploy before the handler runs", async () => {
      const assignLabel = vi.fn();
      const { hono } = buildApi({ assignLabel }, "evaluators:deploy");

      const response = await request(hono, "/api/evaluators/evaluator_1/labels/production", {
        method: "PUT",
        headers: jsonHeaders,
        body: JSON.stringify({ version: 1 }),
      });

      expect(response.status).toBe(403);
      expect(assignLabel).not.toHaveBeenCalled();
    });
  });
});
