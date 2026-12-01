/**
 * Setup's span when, as in the child, no tracer exists until the scenario SDK starts one.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { afterAll, describe, expect, it, vi } from "vitest";

import { runAroundHooks } from "../services/scenario-child-execution.service.ts";
import type { ScenarioHookCaller } from "../services/scenario-run-hooks.service.ts";

const tracing = vi.hoisted(() => ({ start: () => {} }));

// The SDK registers the tracer provider the first time it is asked to; this one is in memory.
vi.mock("@langwatch/scenario", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  setupScenarioTracing: () => tracing.start(),
}));

describe("runAroundHooks()", () => {
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  tracing.start = () => provider.register();

  afterAll(async () => {
    await provider.shutdown();
  });

  describe("when setup reports changes before anything has started tracing", () => {
    /** @scenario "Each change a hook reports is a scenario.change span event on its hook span" */
    it("exports setup's span with its change events and keeps its trace id", async () => {
      const caller = createApiFixture<ScenarioHookCaller>({
        runState: null,
        callChanges: [],
        callHook: async () => ({ state: {}, changes: ["Created account acc_1"] }),
      });

      const { hooks } = await runAroundHooks({
        hookTarget: { caller, declared: { setup: true, teardown: false } },
        runTurns: async () => ({ success: true }),
      });

      const setupSpan = exporter.getFinishedSpans().find(({ name }) => name === "scenario.setup");
      expect(setupSpan?.events.map(({ name, attributes }) => ({ name, attributes }))).toEqual([
        { name: "scenario.change", attributes: { summary: "Created account acc_1" } },
      ]);
      expect(hooks?.setup?.traceId).toBe(setupSpan?.spanContext().traceId);
    });
  });
});
