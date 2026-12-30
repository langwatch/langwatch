/**
 * A peer's synchronous Studio event reaches the project's engine under a deadline; a refusal is
 * a handled error whose log line names the upstream status and the runtime's error type.
 * The cases over the real engine transport are in the transport integration test beside it.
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
import { InvokePayloadTooLargeError } from "../../channels/workflow-nlp-lambda.channel.ts";
import { STUDIO_SYNC_TIMEOUT_DEFAULT_MS } from "../../rules/studio-sync.rules.ts";
import { WorkflowStudioSyncService } from "../workflow-studio-sync.service.ts";

const event: StudioClientEvent = { type: "is_alive", payload: {} };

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

    /** @scenario "A queued online evaluation says that nobody waits for it" */
    it("forwards that nobody waits for the run", async () => {
      const { calls, service } = buildService({
        ok: true,
        status: 200,
        statusText: "OK",
        body: { status: "success", result: {} },
      });
      const call = { projectId: "project_1", event, origin: "evaluation" } as const;

      await service.execute({ ...call, isBackground: true });
      await service.execute(call);

      expect(calls.map(({ isBackground }) => isBackground)).toEqual([true, undefined]);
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

  describe("when a dependency times out before the run's deadline", () => {
    it("lets that dependency's failure through instead of calling it an engine timeout", async () => {
      const storageTimeout = new DOMException("upload idle", "TimeoutError");
      const runtime: WorkflowNlpRuntime = { dispatch: () => Promise.reject(storageTimeout) };
      const service = WorkflowStudioSyncService.create({
        runtime,
        logger: createTestLogger().logger,
      });

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation" }),
      ).rejects.toBe(storageTimeout);
    });
  });

  describe("when the invoke is refused before the engine runs", () => {
    const throttled = new Error("Rate exceeded");
    throttled.name = "TooManyRequestsException";
    const tooLarge = new InvokePayloadTooLargeError({ bytes: 2, limit: 1, path: "/go" });

    /** @scenario "An invoke refused before the engine runs names why" */
    it.each([
      { refusal: throttled, meta: { upstreamStatus: 429 } },
      { refusal: tooLarge, meta: { upstreamStatus: 413, bytes: 2, limitBytes: 1 } },
    ])("throws $refusal.name with $meta", async ({ refusal, meta }) => {
      const service = WorkflowStudioSyncService.create({
        runtime: { dispatch: () => Promise.reject(refusal) },
        logger: createTestLogger().logger,
      });

      await expect(
        service.execute({ projectId: "project_1", event, origin: "evaluation" }),
      ).rejects.toMatchObject({
        code: "workflow_execution_failed",
        meta: { ...meta, errorType: refusal.name },
      });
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
  });
});
