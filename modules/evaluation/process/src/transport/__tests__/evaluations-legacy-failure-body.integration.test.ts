/**
 * @vitest-environment node
 * What the evaluate doors tell a caller whose body is not JSON, or not an evaluation.
 */
import { canonicalErrorResponse, createRestRuntime } from "@langwatch/api/rest";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";
import type * as observabilityModule from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { evaluationsLegacyRest } from "../evaluations-legacy.rest.ts";

const loggerSpies = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => loggerSpies,
}));

const PROJECT_ID = "project-1";

describe("given an evaluate door", () => {
  describe("when the body is not sent as json", () => {
    it.each([
      "/api/evaluations/basic/evaluate",
      "/api/evaluations/langevals/valid_format/evaluate",
      "/api/guardrails/basic/evaluate",
    ])("answers %s with the framework's 400 malformed_request before the handler", async (path) => {
      const runtime = createRestRuntime({
        authorization: restTestAuthorization(),
        identity: {
          authenticate: () => ({
            actor: { type: "user", id: "user-1" },
            scope: { tier: "project", id: PROJECT_ID },
          }),
        },
      });
      const app = runtime.mount(evaluationsLegacyRest.router(), {
        // "{}" parses, so a handler reached here would call the empty fixture and 500.
        app: () => createApiFixture<EvaluationApi>({}),
        onError: (error, context) =>
          HandledError.isHandled(error)
            ? canonicalErrorResponse(error, context)
            : context.json({ error: String(error) }, 500),
      });

      const response = await app.fetch(
        new Request(`http://api.test${path}`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "{}",
        }),
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("content-type")).toMatch(/^application\/json/);
      await expect(response.json()).resolves.toMatchObject({ code: "malformed_request" });
    });
  });
});

describe("given an evaluate door and a body that is JSON but not an evaluation", () => {
  const sendBody = (path: string, body: unknown) => {
    const runtime = createRestRuntime({
      authorization: restTestAuthorization(),
      identity: {
        authenticate: () => ({
          actor: { type: "user", id: "user-1" },
          scope: { tier: "project", id: PROJECT_ID },
        }),
      },
    });
    const app = runtime.mount(evaluationsLegacyRest.router(), {
      app: () =>
        createApiFixture<EvaluationApi>({
          findMonitorBySlug: () => Promise.resolve(null),
          listCustomEvaluators: () => Promise.resolve([]),
        }),
      onError: (error, context) => context.json({ error: String(error) }, 500),
    });

    return app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  };

  describe("when the body omits the data the evaluator scores", () => {
    /** @scenario "An evaluate request that fails validation answers 400 with the sentence" */
    it("answers 400 with the validation sentence under error", async () => {
      loggerSpies.error.mockClear();

      const response = await sendBody("/api/evaluations/langevals/valid_format/evaluate", {
        settings: {},
      });

      expect(response.status).toBe(400);
      const body = (await response.json()) as { error?: unknown };
      expect(typeof body.error).toBe("string");
      expect(body.error).toContain("data");
      expect(loggerSpies.error).toHaveBeenCalledTimes(1);
    });
  });
});

describe("given an evaluate door reached with the evaluator in the path", () => {
  it.each([
    ["/api/evaluations/basic/evaluate", "basic"],
    ["/api/evaluations/langevals/valid_format/evaluate", "langevals/valid_format"],
    ["/api/guardrails/basic/evaluate", "basic"],
  ])("resolves %s from the path value alone", async (path, slug) => {
    const findMonitorBySlug = vi.fn(() => Promise.resolve(null));
    const runtime = createRestRuntime({
      authorization: restTestAuthorization(),
      identity: {
        authenticate: () => ({
          actor: { type: "user", id: "user-1" },
          scope: { tier: "project", id: PROJECT_ID },
        }),
      },
    });
    const app = runtime.mount(evaluationsLegacyRest.router(), {
      app: () =>
        createApiFixture<EvaluationApi>({
          findMonitorBySlug,
          listCustomEvaluators: () => Promise.resolve([]),
        }),
      onError: (error, context) => context.json({ error: String(error) }, 500),
    });

    await app.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { input: "hi" } }),
      }),
    );

    expect(findMonitorBySlug).toHaveBeenCalledWith(expect.objectContaining({ slug }));
  });
});

describe("given an evaluate call whose evaluator ran", () => {
  describe("when the event pipeline refuses the verdict", () => {
    /** @scenario "An evaluate call whose verdict cannot be recorded answers a retryable 503" */
    it("answers a retryable 503 instead of a 200 for a verdict never stored", async () => {
      const runtime = createRestRuntime({
        authorization: restTestAuthorization(),
        identity: {
          authenticate: () => ({
            actor: { type: "user", id: "user-1" },
            scope: { tier: "project", id: PROJECT_ID },
          }),
        },
      });
      const reportEvaluation = vi.fn(() =>
        Promise.reject(new Error("Cannot send to queue after its drain has finished")),
      );
      const app = runtime.mount(evaluationsLegacyRest.router(), {
        app: () =>
          createApiFixture<EvaluationApi>({
            findMonitorBySlug: () => Promise.resolve(null),
            listCustomEvaluators: () => Promise.resolve([]),
            findModelForFeature: () => Promise.resolve(null),
            runEvaluator: () =>
              Promise.resolve({ status: "processed", score: 1, passed: true } as never),
            reportEvaluation,
          }),
        onError: (error, context) =>
          HandledError.isHandled(error)
            ? canonicalErrorResponse(error, context)
            : context.json({ error: String(error) }, 500),
      });

      const response = await app.fetch(
        new Request("http://api.test/api/evaluations/langevals/valid_format/evaluate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: { input: "hi", output: "hello" }, settings: {} }),
        }),
      );

      expect(reportEvaluation).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(503);
      // A platform fault: the envelope masks the code, and keeps the status and the retry hint.
      await expect(response.json()).resolves.toMatchObject({ retryable: true });
    });
  });
});

describe("given an evaluate call from a caller that asks for an event stream", () => {
  const streamedApp = (
    reportEvaluation: EvaluationApi["reportEvaluation"],
    overrides: Partial<EvaluationApi> = {},
  ) =>
    createRestRuntime({
      authorization: restTestAuthorization(),
      identity: {
        authenticate: () => ({
          actor: { type: "user", id: "user-1" },
          scope: { tier: "project", id: PROJECT_ID },
        }),
      },
    }).mount(evaluationsLegacyRest.router(), {
      app: () =>
        createApiFixture<EvaluationApi>({
          findMonitorBySlug: () => Promise.resolve(null),
          listCustomEvaluators: () => Promise.resolve([]),
          findModelForFeature: () => Promise.resolve(null),
          runEvaluator: () =>
            Promise.resolve({ status: "processed", score: 1, passed: true } as never),
          reportEvaluation,
          ...overrides,
        }),
      onError: (error, context) => context.json({ error: String(error) }, 500),
    });

  const evaluateStreamed = (app: ReturnType<typeof streamedApp>) =>
    app.fetch(
      new Request("http://api.test/api/evaluations/langevals/valid_format/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ data: { input: "hi", output: "hello" }, settings: {} }),
      }),
    );

  describe("when the evaluator answers", () => {
    /** @scenario "An evaluate caller behind a proxy can ask for the answer as an event stream" */
    it("streams the JSON answer and its status as one result event", async () => {
      const response = await evaluateStreamed(
        streamedApp(() => Promise.resolve(undefined as never)),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
      const text = await response.text();
      expect(text.startsWith("event: result\ndata: ")).toBe(true);
      const result = JSON.parse(text.slice("event: result\ndata: ".length)) as {
        status: number;
        body: { status: string; passed: boolean };
      };
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ status: "processed", passed: true });
    });
  });

  describe("when the run fails after the stream opened", () => {
    /** @scenario "An evaluate caller behind a proxy can ask for the answer as an event stream" */
    it("writes the failure's status into the result event with no internal detail", async () => {
      const response = await evaluateStreamed(
        streamedApp(() =>
          Promise.reject(new Error("Cannot send to queue at 10.0.0.7 after its drain")),
        ),
      );

      const text = await response.text();
      const result = JSON.parse(text.slice("event: result\ndata: ".length)) as {
        status: number;
        body: { error: string; retryable: boolean };
      };
      expect(result.status).toBe(503);
      expect(result.body.retryable).toBe(true);
      expect(result.body.error).not.toContain("10.0.0.7");
    });
  });

  describe("when the store is behind the schema after the stream opened", () => {
    it("writes upgrade_in_progress with its retry wait into the result event", async () => {
      const behind = Object.assign(new Error("relation does not exist"), { code: "42P01" });
      const response = await evaluateStreamed(
        streamedApp(() => Promise.resolve(undefined as never), {
          findMonitorBySlug: () => Promise.reject(behind),
        }),
      );

      const text = await response.text();
      const result = JSON.parse(text.slice("event: result\ndata: ".length)) as {
        status: number;
        body: { code: string; retryable: boolean; retry_after_seconds: number };
      };
      expect(result.status).toBe(503);
      expect(result.body).toMatchObject({
        code: "upgrade_in_progress",
        retryable: true,
        retry_after_seconds: 10,
      });
    });
  });
});
