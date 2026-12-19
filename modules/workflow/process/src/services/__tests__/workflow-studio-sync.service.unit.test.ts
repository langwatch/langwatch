/**
 * A peer's synchronous Studio event reaches the project's engine under a deadline; a refusal is
 * a handled error whose log line names the upstream status and the runtime's error type.
 * @see modules/workflow/specs/studio-sync-execution.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import type { StudioClientEvent } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import type {
  WorkflowNlpDispatchInput,
  WorkflowNlpDispatchResponse,
  WorkflowNlpRuntime,
} from "../../app/workflow.app.ts";
import { HttpWorkflowNlpRuntimeAdapter } from "../../channels/http/http.workflow-nlp-runtime.channel.ts";
import type { NlpLambdaInvoke } from "../../channels/nlp-lambda.channel.ts";
import { STUDIO_SYNC_TIMEOUT_DEFAULT_MS } from "../../rules/studio-sync.rules.ts";
import { WorkflowStudioSyncService } from "../workflow-studio-sync.service.ts";

const event: StudioClientEvent = { type: "is_alive", payload: {} };
const SEPARATOR = "\u0000".repeat(8);

function buildService(answer: { ok: boolean; status: number; statusText: string; body: unknown }) {
  const calls: WorkflowNlpDispatchInput[] = [];
  const { logger, lines } = createTestLogger();
  const runtime: WorkflowNlpRuntime = {
    dispatch: async (input): Promise<WorkflowNlpDispatchResponse> => {
      calls.push(input);
      return {
        ok: answer.ok,
        status: answer.status,
        statusText: answer.statusText,
        json: async () => answer.body,
        text: async () => JSON.stringify(answer.body),
      };
    },
  };

  return { calls, lines, service: WorkflowStudioSyncService.create({ runtime, logger }) };
}

/** The project's function as the hosted product reaches it, answering through `invoke`. */
function overLambda(invoke: NlpLambdaInvoke["invoke"]) {
  const { logger, lines } = createTestLogger();
  const runtime = HttpWorkflowNlpRuntimeAdapter.onProjectFunctions({
    functions: { arnFor: () => Promise.resolve("arn:aws:lambda:eu-central-1:1:function:nlpgo") },
    lambda: { invoke },
  });
  return { lines, service: WorkflowStudioSyncService.create({ runtime, logger }) };
}

/** Never settles until the signal it was given aborts, as the SDK behaves. */
function hangingUntilAborted(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

describe("WorkflowStudioSyncService", () => {
  describe("when the engine answers", () => {
    /** @scenario "A synchronous Studio event carries a deadline when its caller names none" */
    it("dispatches to the project's engine under the default deadline", async () => {
      const { calls, service } = buildService({
        ok: true,
        status: 200,
        statusText: "OK",
        body: { status: "success", result: { passed: true } },
      });

      const answer = await service.execute({
        projectId: "project_1",
        event,
        origin: "evaluation",
        causalityDepth: 2,
      });

      expect(calls).toEqual([
        {
          projectId: "project_1",
          body: event,
          origin: "evaluation",
          causalityDepth: 2,
          timeoutMs: STUDIO_SYNC_TIMEOUT_DEFAULT_MS,
        },
      ]);
      expect(answer).toEqual({ status: "success", result: { passed: true } });
    });

    /** @scenario "A caller's own deadline and cancellation reach the engine call" */
    it("forwards the caller's deadline and cancellation", async () => {
      const { calls, service } = buildService({
        ok: true,
        status: 200,
        statusText: "OK",
        body: { status: "success", result: {} },
      });
      const caller = new AbortController();

      await service.execute({
        projectId: "project_1",
        event,
        origin: "evaluation",
        timeoutMs: 1_000,
        signal: caller.signal,
      });

      expect(calls[0]?.timeoutMs).toBe(1_000);
      expect(calls[0]?.signal).toBe(caller.signal);
    });
  });

  describe("when the engine does not answer in time", () => {
    /** @scenario "An engine that does not answer in time ends the run as timed out" */
    it("refuses the run as timed out and logs the deadline", async () => {
      const { lines, service } = overLambda(({ signal }) => hangingUntilAborted(signal));

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation", timeoutMs: 20 }),
      ).rejects.toMatchObject({ code: "workflow_execution_timed_out" });

      expect(lines.findLine("error", "did not answer in time")).toMatchObject({
        projectId: "project_1",
        origin: "evaluation",
        timeoutMs: 20,
      });
    });
  });

  describe("when the engine's headers arrive but its body outlives the deadline", () => {
    /** @scenario "An engine that does not answer in time ends the run as timed out" */
    it("refuses the run as timed out, not as an unclassified body-read error", async () => {
      const { logger } = createTestLogger();
      const runtime = HttpWorkflowNlpRuntimeAdapter.create({
        serviceUrl: "http://nlpgo.test",
        fetch: (_url, init) =>
          Promise.resolve(
            new Response(
              new ReadableStream({
                start(controller) {
                  const signal = init?.signal ?? undefined;
                  signal?.addEventListener("abort", () => controller.error(signal.reason), {
                    once: true,
                  });
                },
              }),
              { status: 200 },
            ),
          ),
      });
      const service = WorkflowStudioSyncService.create({ runtime, logger });

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation", timeoutMs: 20 }),
      ).rejects.toMatchObject({ code: "workflow_execution_timed_out" });
    });
  });

  describe("when the engine refuses", () => {
    it("throws workflow_execution_failed", async () => {
      const { service } = buildService({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
        body: "<html>bad gateway</html>",
      });

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation" }),
      ).rejects.toMatchObject({ code: "workflow_execution_failed" });
    });

    /** @scenario "An engine that cannot start logs the runtime's error type" */
    it("logs the runtime's error type and the upstream status", async () => {
      const { lines, service } = buildService({
        ok: false,
        status: 502,
        statusText: "Unhandled",
        body: { errorType: "Runtime.InvalidEntrypoint", errorMessage: "ProcessPermissionDenied" },
      });

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation" }),
      ).rejects.toMatchObject({
        code: "workflow_execution_failed",
        meta: { upstreamStatus: 502, errorType: "Runtime.InvalidEntrypoint" },
      });

      expect(lines.findLine("error", "non-OK response")).toMatchObject({
        projectId: "project_1",
        origin: "evaluation",
        upstreamStatus: 502,
        errorType: "Runtime.InvalidEntrypoint",
        errorMessage: "ProcessPermissionDenied",
      });
    });

    /** @scenario "An engine 4xx or 5xx answer is a failure, never a success" */
    it("reads an engine 500 behind the Lambda prelude as a failure", async () => {
      const { service } = overLambda(() =>
        Promise.resolve({
          statusCode: 200,
          payload: `{"statusCode":500,"headers":{}}${SEPARATOR}{"detail":"boom"}`,
        }),
      );

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation" }),
      ).rejects.toMatchObject({ code: "workflow_execution_failed", meta: { upstreamStatus: 500 } });
    });
  });
});
