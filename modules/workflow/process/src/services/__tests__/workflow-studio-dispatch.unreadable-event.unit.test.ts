/** @see modules/workflow/specs/studio-lambda-stream.feature */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type * as TestHarness from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({
  lines: [] as { level: number; msg?: string; [field: string]: unknown }[],
}));

vi.mock("@langwatch/observability", async (importOriginal) => {
  const harness = await vi.importActual<typeof TestHarness>("@langwatch/test-harness");
  const { logger, lines } = harness.createTestLogger();
  captured.lines = lines;
  return { ...(await importOriginal<object>()), createLogger: () => logger };
});

import { WorkflowStudioDispatchService } from "../workflow-studio-dispatch.service.ts";

const FRAME = 'data: {"type":"debug","payload":"said zq7marka';

describe("given an engine that writes an event which is not JSON", () => {
  /** @scenario "An engine event that is not JSON is logged by its length" */
  it("fails the run and logs the event's length alone", async () => {
    const reader = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`${FRAME}\n\n`));
        controller.close();
      },
    }).getReader();
    const service = WorkflowStudioDispatchService.create({
      stream: { open: async () => reader },
      modelProviders: createApiFixture<ModelProviderApi>({ getForProject: async () => ({}) }),
    });

    const onEvent = vi.fn();
    await service.postEvent({
      projectId: "project-1",
      event: { type: "stop_execution", payload: { trace_id: "t" } },
      onEvent,
    });

    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    const line = captured.lines.find(({ frameLength }) => frameLength !== undefined);
    expect(line).toMatchObject({
      frameLength: FRAME.length,
      msg: "An event of the workflow engine could not be parsed",
    });
    expect(line).not.toHaveProperty("event");
  });
});
