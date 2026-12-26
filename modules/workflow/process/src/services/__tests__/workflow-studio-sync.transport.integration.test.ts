/**
 * The Studio sync service over the real engine transport: the deadline it sets ends a hung call
 * or a slow body as timed out, and an engine 500 behind the Lambda prelude is a failure.
 * @see modules/workflow/specs/studio-sync-execution.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import type { StudioClientEvent } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { HttpWorkflowNlpRuntimeAdapter } from "../../channels/http/http.workflow-nlp-runtime.channel.ts";
import type { NlpLambdaInvoke } from "../../channels/nlp-lambda.channel.ts";
import { WorkflowStudioSyncService } from "../workflow-studio-sync.service.ts";

const event: StudioClientEvent = { type: "is_alive", payload: {} };
const SEPARATOR = "\u0000".repeat(8);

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

describe("WorkflowStudioSyncService over the engine transport", () => {
  describe("when it calls the engine", () => {
    /** @scenario "The engine is told how long the caller waits" */
    it.each([
      [undefined, "300000"],
      [20_000, "20000"],
    ])("tells the engine how long a call with deadline %s waits", async (timeoutMs, header) => {
      const answer = { statusCode: 200, payload: '{"status":"success","result":{}}' };
      const payloads: string[] = [];
      const { service } = overLambda(({ payload }) => {
        payloads.push(payload);
        return Promise.resolve(answer);
      });

      await service.execute({
        projectId: "project_1",
        event,
        origin: "evaluation",
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });

      expect(JSON.parse(payloads[0]!).headers).toMatchObject({ "X-LangWatch-Timeout-Ms": header });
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

  describe("when the engine answers 500 behind the Lambda prelude", () => {
    /** @scenario "An engine 4xx or 5xx answer is a failure, never a success" */
    it("reads the answer as a failure", async () => {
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
