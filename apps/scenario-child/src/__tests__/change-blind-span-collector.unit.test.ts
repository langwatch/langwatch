/**
 * The judge's trace digest leaves out what a call block reported it changed (ADR-234).
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import * as ScenarioRunner from "@langwatch/scenario";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, describe, expect, it } from "vitest";

import { ChangeBlindSpanCollector } from "../services/change-blind-span-collector.service.ts";

describe("ChangeBlindSpanCollector", () => {
  const inner = new ScenarioRunner.JudgeSpanCollector();
  const provider = new TracerProvider({ spanProcessors: [inner] });

  afterAll(() => provider.shutdown());

  describe("when a turn's span carries a call block's changes", () => {
    /** @scenario "A connector call block's changes attach to their turn" */
    it("keeps the span and its other events from the judge's digest, and not the changes", () => {
      const tracer = provider.getTracer("test");
      const turn = tracer.startSpan("turn 1", {
        attributes: { "langwatch.thread.id": "thread_1" },
      });
      turn.addEvent("scenario.change", { summary: "Refunded order ord_3 (turn 1)" });
      turn.addEvent("agent.reply", { text: "Refunded." });
      turn.end();

      const spans = ChangeBlindSpanCollector.create({ inner }).getSpansForThread("thread_1");
      const digest = ScenarioRunner.judgeSpanDigestFormatter.format(spans);

      const eventNames = spans.map(({ name, events }) => [name, events.map((e) => e.name)]);
      expect(eventNames).toEqual([["turn 1", ["agent.reply"]]]);
      expect(spans[0]?.spanContext().spanId).toBe(turn.spanContext().spanId);
      expect(digest).toContain("agent.reply");
      expect(digest).not.toContain("Refunded order ord_3");
      expect(digest).not.toContain("scenario.change");
    });
  });
});
