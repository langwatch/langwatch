/** @see modules/trace/specs/trace-import.feature */
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import type {
  ImportTracesCommandData,
  RecordEvaluationOutcomeCommandData,
  RecordSpanCommandData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  type HistoryTrace,
  TraceHistoryHandOffService,
} from "../trace-history-hand-off.service.ts";

const NOW = 1_700_000_000_000;

function traceOf({ id, spans = 2, name = "span" }: { id: string; spans?: number; name?: string }) {
  const outcome = { traceId: id, evaluationId: `${id}-eval` };
  return {
    traceId: id,
    spans: Array.from({ length: spans }, (_, index) => ({
      tenantId: "project-1",
      span: { traceId: id, spanId: `${id}-${index}`, name } as OtlpSpan,
      resource: null,
      instrumentationScope: null,
      piiRedactionLevel: "ESSENTIAL",
    })),
    outcomes: [outcome as RecordEvaluationOutcomeCommandData],
  } satisfies HistoryTrace;
}

/** The hand-off over a collection that answers a span in `held` as recorded by another request. */
function handOff({ held = [], refuses = false }: { held?: string[]; refuses?: boolean } = {}) {
  const imported: ImportTracesCommandData[] = [];
  const recorded: RecordSpanCommandData[] = [];
  const outcomes: RecordEvaluationOutcomeCommandData[] = [];
  const service = TraceHistoryHandOffService.create({
    collect: async ({ spans, handOff: send }) => {
      const isHeld = ({ span }: (typeof spans)[number]) => held.includes(span.spanId);
      const claimed = spans.filter((each) => !isHeld(each));
      const answers = await send(claimed.map((each) => ({ ...each, occurredAt: NOW })));
      return spans.map((each) => {
        if (isHeld(each)) return { status: "deduped" };
        const answer = answers[claimed.indexOf(each)];
        return { status: answer?.status === "recorded" ? "collected" : "failed" };
      });
    },
    commands: {
      importTraces: async (command) => {
        if (refuses) throw new Error("the queue is closed");
        imported.push(command);
      },
      recordSpans: async (spans) => {
        recorded.push(...spans);
        return spans.map(() => ({ status: "staged" }));
      },
      recordEvaluationOutcomes: async (each) => {
        outcomes.push(...each);
      },
    },
    mintBatchId: () => `batch-${imported.length}`,
    now: () => NOW,
  });
  const tracesOf = ({ spans }: ImportTracesCommandData) => [
    ...new Set(spans.map(({ span }) => span.traceId)),
  ];
  return { service, imported, recorded, outcomes, tracesOf };
}

describe("given old traces to hand to the pipeline", () => {
  describe("when there are more than one command carries", () => {
    /** @scenario "Old traces travel in commands the queue can carry" */
    it("cuts them between traces, by their number", async () => {
      const { service, imported, tracesOf } = handOff();
      const traces = Array.from({ length: 450 }, (_, index) => traceOf({ id: `t${index}` }));

      const answers = await service.ingest(traces);

      expect(imported.map((command) => tracesOf(command).length)).toEqual([200, 200, 50]);
      expect(imported.flatMap(tracesOf)).toEqual(traces.map(({ traceId }) => traceId));
      expect(imported.flatMap(({ outcomes }) => outcomes)).toHaveLength(450);
      expect(new Set(imported.map(({ batchId }) => batchId)).size).toBe(3);
      expect(answers).toHaveLength(900);
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set(["collected"]));
    });

    /** @scenario "Old traces travel in commands the queue can carry" */
    it("cuts them between traces, by their size", async () => {
      const { service, imported, tracesOf } = handOff();
      const long = "x".repeat(1_500_000);

      await service.ingest(["a", "b", "c"].map((id) => traceOf({ id, name: long })));

      expect(imported.map(tracesOf)).toEqual([["a", "b"], ["c"]]);
    });
  });

  describe("when another request holds a span of one", () => {
    /** @scenario "A trace with a span recorded elsewhere goes span by span" */
    it("records that trace's other span and outcome on their own", async () => {
      const { service, imported, recorded, outcomes, tracesOf } = handOff({ held: ["known-0"] });

      const answers = await service.ingest([traceOf({ id: "known" }), traceOf({ id: "new" })]);

      expect(imported.map(tracesOf)).toEqual([["new"]]);
      expect(recorded.map(({ span }) => span.spanId)).toEqual(["known-1"]);
      expect(outcomes.map(({ traceId }) => traceId)).toEqual(["known"]);
      expect(answers.map(({ status }) => status)).toEqual([
        "deduped",
        "collected",
        "collected",
        "collected",
      ]);
    });
  });

  describe("when the queue refuses the command", () => {
    /** @scenario "A command that could not be sent fails its spans" */
    it("answers every span as failed", async () => {
      const { service } = handOff({ refuses: true });

      const answers = await service.ingest([traceOf({ id: "a" }), traceOf({ id: "b" })]);

      expect(answers.map(({ status }) => status)).toEqual(Array(4).fill("failed"));
    });
  });

  describe("when there are none", () => {
    it("sends no command", async () => {
      const { service, imported } = handOff();

      expect(await service.ingest([])).toEqual([]);
      expect(imported).toEqual([]);
    });
  });
});
