/** @see modules/trace/specs/trace-import.feature */
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import type {
  ImportTracesCommandData,
  RecordEvaluationOutcomeCommandData,
  RecordSpanCommandData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ImportTracesCommand } from "../../../../eventing/trace-import.commands.ts";
import {
  type HistoryTrace,
  TraceHistoryHandOffService,
} from "../trace-history-hand-off.service.ts";

const NOW = 1_700_000_000_000;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function traceOf({
  id,
  spans = 2,
  name = "span",
  startedAt = () => NOW,
}: {
  id: string;
  spans?: number;
  name?: string;
  startedAt?: (span: number) => number;
}) {
  const outcome = { traceId: id, evaluationId: `${id}-eval` };
  return {
    traceId: id,
    spans: Array.from({ length: spans }, (_, index) => ({
      tenantId: "project-1",
      span: {
        traceId: id,
        spanId: `${id}-${index}`,
        name,
        startTimeUnixNano: `${startedAt(index)}000000`,
      } as OtlpSpan,
      resource: null,
      instrumentationScope: null,
      piiRedactionLevel: "ESSENTIAL",
    })),
    outcomes: [outcome as RecordEvaluationOutcomeCommandData],
  } satisfies HistoryTrace;
}

/** The hand-off over a collection that answers some spans itself, by their id. */
function handOff({
  answered = {},
  refuses = false,
  refusesSingle,
}: {
  answered?: Record<string, "failed" | "filtered">;
  refuses?: boolean;
  refusesSingle?: "spans" | "outcomes";
} = {}) {
  const imported: ImportTracesCommandData[] = [];
  const recorded: RecordSpanCommandData[] = [];
  const outcomes: RecordEvaluationOutcomeCommandData[] = [];
  const service = TraceHistoryHandOffService.create({
    collect: async ({ spans, handOff: send }) => {
      const claimed = spans.filter(({ span }) => !answered[span.spanId]);
      const failed = spans.filter(({ span }) => answered[span.spanId] === "failed");
      const answers = await send(
        claimed.map((each) => ({ ...each, occurredAt: NOW })),
        { failedTraceIds: new Set(failed.map(({ span }) => span.traceId)) },
      );
      return spans.map((each) => {
        const status = answered[each.span.spanId];
        if (status) return { status };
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
        if (refusesSingle === "spans") throw new Error("the queue is closed");
        recorded.push(...spans);
        return spans.map(() => ({ status: "staged" }));
      },
      recordEvaluationOutcomes: async (each) => {
        if (refusesSingle === "outcomes") throw new Error("the queue is closed");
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

    /** @scenario "Old traces of many weeks travel in several commands" */
    it("cuts them between traces, by the weeks they started in", async () => {
      const { service, imported, tracesOf } = handOff();
      const traces = Array.from({ length: 120 }, (_, week) =>
        traceOf({ id: `t${week}`, startedAt: () => NOW - week * WEEK_MS }),
      );

      await service.ingest(traces);

      expect(imported.map((command) => tracesOf(command).length)).toEqual([50, 50, 20]);
      expect(imported.flatMap(tracesOf)).toEqual(traces.map(({ traceId }) => traceId));
    });

    /** @scenario "Old traces sent twice at once count once" */
    it("puts the same traces on the same lane, and others on others", async () => {
      const { service, imported } = handOff();
      const ids = Array.from({ length: 20 }, (_, index) => `t${index}`);

      for (const id of [...ids, ...ids]) await service.ingest([traceOf({ id })]);

      const lanes = imported.map((command) => ImportTracesCommand.getGroupKey(command));
      expect(lanes.slice(20)).toEqual(lanes.slice(0, 20));
      expect(new Set(lanes).size).toBeGreaterThan(1);
    });
  });

  describe("when no command can carry one of them", () => {
    const tooLarge = traceOf({ id: "odd", name: "x".repeat(8_100_000) });
    const tooLong = traceOf({ id: "odd", spans: 51, startedAt: (span) => NOW - span * WEEK_MS });

    /** @scenario "A trace no command can carry goes span by span" */
    it.each([
      ["its size", tooLarge],
      ["the weeks it covers", tooLong],
    ])("records that one span by span, for %s", async (_, odd) => {
      const { service, imported, recorded, outcomes, tracesOf } = handOff();

      const answers = await service.ingest([odd, traceOf({ id: "new" })]);

      expect(imported.map(tracesOf)).toEqual([["new"]]);
      expect(recorded).toHaveLength(odd.spans.length);
      expect(outcomes.map(({ traceId }) => traceId)).toEqual(["odd"]);
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set(["collected"]));
    });
  });

  describe("when the queue refuses the one that goes span by span", () => {
    /** @scenario "A refused trace that goes span by span fails alone" */
    it.each(["spans", "outcomes"] as const)("fails that one only, for its %s", async (part) => {
      const { service, imported, tracesOf } = handOff({ refusesSingle: part });
      const odd = traceOf({ id: "odd", name: "x".repeat(8_100_000) });

      const answers = await service.ingest([traceOf({ id: "new" }), odd]);

      expect(imported.map(tracesOf)).toEqual([["new"]]);
      expect(answers.map(({ status }) => status)).toEqual([
        "collected",
        "collected",
        "failed",
        "failed",
      ]);
    });
  });

  describe("when a span of one could not be prepared", () => {
    /** @scenario "A trace with a failed span is sent as a whole later" */
    it("sends none of that trace, and the other one whole", async () => {
      const { service, imported, recorded, outcomes, tracesOf } = handOff({
        answered: { "odd-0": "failed" },
      });

      const answers = await service.ingest([traceOf({ id: "odd" }), traceOf({ id: "new" })]);

      expect(imported.map(tracesOf)).toEqual([["new"]]);
      expect([...recorded, ...outcomes]).toEqual([]);
      expect(answers.map(({ status }) => status)).toEqual([
        "failed",
        "failed",
        "collected",
        "collected",
      ]);
    });
  });

  describe("when a rule of the project drops a span of one", () => {
    /** @scenario "A trace with a dropped span keeps its other spans" */
    it("sends the rest of the trace in the same command", async () => {
      const { service, imported, recorded } = handOff({ answered: { "odd-0": "filtered" } });

      await service.ingest([traceOf({ id: "odd" }), traceOf({ id: "new" })]);

      expect(imported.map(({ spans }) => spans.map(({ span }) => span.spanId))).toEqual([
        ["odd-1", "new-0", "new-1"],
      ]);
      expect(recorded).toEqual([]);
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
