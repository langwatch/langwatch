/**
 * @see modules/trace/specs/trace-import.feature
 */
import { PlanLimitExceededError } from "@langwatch/entitlement-contract";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { Temporal } from "@langwatch/time";
import type { CollectorEvaluationReceivedEventData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryTraceImportClaimRepository } from "../../../../repositories/memory/memory.trace-import-claim.repository.ts";
import { MemoryTraceRecordedSpanRepository } from "../../../../repositories/memory/memory.trace-recorded-span.repository.ts";
import { RedisTraceImportClaimRepository } from "../../../../repositories/redis/redis.trace-import-claim.repository.ts";
import type { TraceImportClaimRepository } from "../../../../repositories/trace-import-claim.repository.ts";
import type { HistoryTrace } from "../trace-history-hand-off.service.ts";
import { TraceImportClaimService } from "../trace-import-claim.service.ts";
import { TraceImportService } from "../trace-import.service.ts";
import type { NormalizedSpanInput, SpanIngestionResult } from "../trace-span-collection.service.ts";

const at = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;
const NOW = at("2026-12-20T12:00:00Z");
const TWO_YEARS_AGO = at("2024-11-02T09:30:00Z");

function traceOf({
  id = "trace-old-1",
  startedAt = TWO_YEARS_AGO,
  ...rest
}: { id?: string; startedAt?: number } & Record<string, unknown> = {}): Record<string, unknown> {
  return {
    trace_id: id,
    spans: [
      {
        trace_id: id,
        span_id: `${id}-span`,
        type: "llm",
        name: "answer",
        model: "gpt-6-luna",
        input: { type: "text", value: "Where is my order?" },
        output: { type: "text", value: "On its way." },
        timestamps: { started_at: startedAt, finished_at: startedAt + 1200 },
      },
    ],
    ...rest,
  };
}

function door({
  enabled = true,
  isSaas = false,
  retentionDays = 1827,
  monthIsFull = false,
  planFailure = monthIsFull
    ? new PlanLimitExceededError("Monthly limit of 1000 traces reached")
    : undefined,
  ingest = () => ({ status: "collected" }),
  hasTraces = true,
  importFails = false,
  claims = MemoryTraceImportClaimRepository.create(),
}: {
  claims?: TraceImportClaimRepository;
  hasTraces?: boolean;
  importFails?: boolean;
  enabled?: boolean;
  isSaas?: boolean;
  retentionDays?: number;
  monthIsFull?: boolean;
  planFailure?: Error | undefined;
  ingest?: (input: NormalizedSpanInput) => SpanIngestionResult;
} = {}) {
  const recorded = MemoryTraceRecordedSpanRepository.create();
  const spans: NormalizedSpanInput[] = [];
  const evaluations: CollectorEvaluationReceivedEventData[] = [];
  const history: HistoryTrace[] = [];
  const together: CollectorEvaluationReceivedEventData[][] = [];
  const recording = { now: 0, most: 0 };
  const logger = { info: vi.fn(), error: vi.fn() };
  const assertWithinAllowance = vi.fn(async () => {
    if (planFailure) throw planFailure;
  });
  const service = TraceImportService.create({
    config: { traceImportEnabled: enabled, isSaas, otlpTracesMaxBodyBytes: 1024 },
    ingestSpans: async (inputs) => {
      spans.push(...inputs);
      return inputs.map(ingest);
    },
    ingestHistory: async (traces) => {
      history.push(...traces);
      const inputs = traces.flatMap((trace) => trace.spans);
      spans.push(...inputs);
      return inputs.map(ingest);
    },
    importEvaluations: async (input) => {
      if (importFails) throw new Error("the queue is closed");
      together.push([...input.evaluations]);
      evaluations.push(...input.evaluations);
    },
    claims: TraceImportClaimService.create(claims),
    hasTraces: async () => hasTraces,
    recordEvaluation: async (evaluation) => {
      recording.now += 1;
      recording.most = Math.max(recording.most, recording.now);
      await Promise.resolve();
      recording.now -= 1;
      evaluations.push(evaluation);
    },
    recorded,
    assertWithinAllowance,
    retention: {
      getResolvedForProject: async () => ({
        traces: retentionDays,
        scenarios: 49,
        experiments: 49,
      }),
    },
    logger,
    now: () => NOW,
  });
  const send = (...traces: Record<string, unknown>[]) =>
    service.importTraces({ projectId: "project-1", traces });
  return {
    service,
    send,
    recorded,
    spans,
    history,
    evaluations,
    together,
    recording,
    logger,
    assertWithinAllowance,
  };
}

const attributesOf = (list: { key: string; value: unknown }[] | undefined) =>
  Object.fromEntries((list ?? []).map(({ key, value }) => [key, value]));

describe("given an install that has not switched the import on", () => {
  describe("when an importer reads the settings or sends traces", () => {
    /** @scenario "The import door is closed by default" */
    it("refuses both and stores nothing", async () => {
      const { service, send, spans } = door({ enabled: false });

      await expect(service.getSettings({ projectId: "project-1" })).rejects.toMatchObject({
        code: "trace_import_disabled",
      });
      await expect(send(traceOf())).rejects.toMatchObject({ code: "trace_import_disabled" });
      expect(spans).toEqual([]);
    });
  });
});

describe("given LangWatch Cloud with the import setting on", () => {
  describe("when an importer sends traces", () => {
    /** @scenario "The import door stays closed on LangWatch Cloud" */
    it("refuses them and stores nothing", async () => {
      const { send, spans } = door({ enabled: true, isSaas: true });

      await expect(send(traceOf())).rejects.toMatchObject({ code: "trace_import_disabled" });
      expect(spans).toEqual([]);
    });
  });
});

describe("given an install with the import switched on", () => {
  describe("when an importer reads the settings", () => {
    /** @scenario "An importer reads what an import must fit" */
    it("answers the reach, the project's retention and the request size", async () => {
      const { service } = door({ retentionDays: 371 });

      expect(await service.getSettings({ projectId: "project-1" })).toEqual({
        project_id: "project-1",
        max_past_days: 1827,
        retention_days: 371,
        max_traces: 200,
        max_body_bytes: 1024,
      });
    });
  });

  describe("when a two-year-old trace is imported", () => {
    /** @scenario "An imported trace keeps its ids, times, metadata and labels" */
    it("records its spans with their ids, times and metadata", async () => {
      const { send, spans } = door();

      const results = await send(
        traceOf({
          metadata: {
            thread_id: "thread-1",
            user_id: "user-1",
            customer_id: "customer-1",
            labels: ["beta", "web"],
            region: "north",
          },
        }),
      );

      expect(results).toEqual([{ trace_id: "trace-old-1", status: "imported", counted: false }]);
      expect(spans).toHaveLength(1);
      expect(spans[0]).toMatchObject({
        tenantId: "project-1",
        imported: true,
        span: {
          traceId: "trace-old-1",
          spanId: "trace-old-1-span",
          startTimeUnixNano: String(TWO_YEARS_AGO * 1_000_000),
        },
      });
      expect(attributesOf(spans[0]?.resource?.attributes)).toEqual({
        "langwatch.thread.id": { stringValue: "thread-1" },
        "langwatch.user.id": { stringValue: "user-1" },
        "langwatch.customer.id": { stringValue: "customer-1" },
        "langwatch.labels": { stringValue: '["beta","web"]' },
        "langwatch.metadata.region": { stringValue: "north" },
        "langwatch.origin": { stringValue: "application" },
      });
    });

    /** @scenario "An imported evaluation keeps its own type, inputs and time" */
    it("records its evaluation with its own type, inputs and time", async () => {
      const { send, evaluations } = door();

      await send(
        traceOf({
          metadata: { thread_id: "thread-1" },
          evaluations: [
            {
              evaluation_id: "eval-1",
              evaluator_id: "check-1",
              name: "Tone",
              type: "ragas/faithfulness",
              status: "processed",
              score: 0.4,
              passed: false,
              inputs: { input: "Where is my order?" },
              timestamps: {
                started_at: TWO_YEARS_AGO + 59_000,
                finished_at: TWO_YEARS_AGO + 60_000,
              },
            },
          ],
        }),
      );

      expect(evaluations).toEqual([
        expect.objectContaining({
          evaluationId: "eval-1",
          evaluatorId: "check-1",
          evaluatorType: "ragas/faithfulness",
          evaluatorName: "Tone",
          score: 0.4,
          passed: false,
          inputs: { input: "Where is my order?" },
          conversationId: "thread-1",
          origin: "backfill",
          occurredAt: TWO_YEARS_AGO + 60_000,
        }),
      ]);
    });

    /** @scenario "An imported user event keeps its own time" */
    it("records its thumbs down with its own id, time, vote and feedback", async () => {
      const { send, spans } = door();

      await send(
        traceOf({
          events: [
            {
              event_id: "event-1",
              event_type: "thumbs_up_down",
              metrics: { vote: -1 },
              event_details: { feedback: "wrong order" },
              timestamp: TWO_YEARS_AGO + 90_000,
            },
          ],
        }),
      );

      expect(spans[1]).toMatchObject({
        imported: true,
        span: {
          traceId: "trace-old-1",
          name: "langwatch.track_event",
          startTimeUnixNano: String((TWO_YEARS_AGO + 90_000) * 1_000_000),
        },
      });
      expect(attributesOf(spans[1]?.span.attributes)).toEqual({
        "event.type": { stringValue: "thumbs_up_down" },
        "event.id": { stringValue: "event-1" },
        "event.metrics.vote": { doubleValue: -1 },
        "event.details.feedback": { stringValue: "wrong order" },
      });
    });
  });

  describe("when a request holds unreadable traces", () => {
    /** @scenario "One unreadable trace does not refuse the others" */
    it("imports the good one and gives each other its reason", async () => {
      const { send, spans } = door();
      const textTime = traceOf({ id: "text-time" });
      (textTime.spans as { timestamps: unknown }[])[0]!.timestamps = {
        started_at: "1730539800",
        finished_at: 1730539801,
      };

      const results = await send(
        traceOf({ id: "good" }),
        { ...traceOf({ id: "no-spans" }), spans: [] },
        textTime,
      );

      expect(results.map(({ trace_id, status }) => [trace_id, status])).toEqual([
        ["good", "imported"],
        ["no-spans", "rejected"],
        ["text-time", "rejected"],
      ]);
      expect(results[1]?.error).toContain("spans");
      expect(results[2]?.error).toContain("started_at");
      expect(spans.map(({ span }) => span.traceId)).toEqual(["good"]);
    });
  });

  describe("when a trace is older than the project keeps traces", () => {
    /** @scenario "A trace the project would delete at once is rejected" */
    it("rejects it, naming the retention, and any trace past five years", async () => {
      const sixtyDays = NOW - 60 * 24 * 60 * 60 * 1000;
      const [old] = await door({ retentionDays: 49 }).send(traceOf({ startedAt: sixtyDays }));
      const [ancient] = await door({ retentionDays: 0 }).send(
        traceOf({ startedAt: at("2021-12-01T00:00:00Z") }),
      );

      expect(old).toMatchObject({ status: "rejected" });
      expect(old?.error).toContain("49 days");
      expect(ancient).toMatchObject({ status: "rejected" });
      expect(ancient?.error).toContain("1827 days");
    });
  });

  describe("when the pipeline fails to take a span", () => {
    /** @scenario "A trace the pipeline did not take is reported as failed" */
    it("reports the trace as failed and records none of its evaluations", async () => {
      const { send, evaluations } = door({
        ingest: ({ span }) =>
          span.traceId === "lost" ? { status: "failed", error: "down" } : { status: "deduped" },
      });
      const evaluated = { evaluations: [{ evaluation_id: "e", name: "Tone", passed: true }] };

      const results = await send(
        traceOf({ id: "lost", ...evaluated }),
        traceOf({ id: "kept", ...evaluated }),
      );

      expect(results.map(({ status }) => status)).toEqual(["failed", "imported"]);
      expect(evaluations.map(({ traceId }) => traceId)).toEqual(["kept"]);
    });
  });

  describe("when a trace was erased on request", () => {
    /** @scenario "A trace the project does not take is rejected" */
    it("rejects it and records none of its evaluations", async () => {
      const { send, evaluations } = door({ ingest: () => ({ status: "filtered" }) });

      const [result] = await send(
        traceOf({ evaluations: [{ evaluation_id: "eval-1", name: "Tone", score: 1 }] }),
      );

      expect(result).toMatchObject({ status: "rejected", counted: false });
      expect(evaluations).toEqual([]);
    });
  });

  describe("when an evaluation cannot be stored", () => {
    /** @scenario "A trace with an evaluation that cannot be stored is rejected whole" */
    it.each([
      { evaluation_id: "eval-1", name: "Tone", timestamps: { finished_at: -1 } },
      { evaluation_id: "eval-1", name: "Tone", evaluator_id: "" },
    ])("rejects the trace before any span is stored", async (evaluation) => {
      const { send, spans } = door();

      const [result] = await send(traceOf({ evaluations: [evaluation] }));

      expect(result).toMatchObject({ status: "rejected" });
      expect(result?.error).toContain("an evaluation");
      expect(spans).toEqual([]);
    });
  });

  describe("when old and recent traces are sent together", () => {
    const evaluated = (id: string) => ({
      evaluations: [{ evaluation_id: `${id}-eval`, name: "Tone", passed: true }],
    });

    /** @scenario "Old traces are handed on together, recent ones span by span" */
    it("hands on the old one whole and records the recent one on its own", async () => {
      const { send, history, together, spans, evaluations } = door();

      const results = await send(
        traceOf({ id: "old", ...evaluated("old") }),
        traceOf({ id: "recent", startedAt: at("2026-12-19T12:00:00Z"), ...evaluated("recent") }),
      );

      expect(results.map(({ status }) => status)).toEqual(["imported", "imported"]);
      expect(history).toEqual([
        {
          traceId: "old",
          spans: [expect.objectContaining({ imported: true })],
          outcomes: [
            expect.objectContaining({
              traceId: "old",
              evaluationId: "old-eval",
              passed: true,
              occurredAt: TWO_YEARS_AGO,
            }),
          ],
        },
      ]);
      expect(spans.map(({ span }) => span.traceId).toSorted()).toEqual(["old", "recent"]);
      expect(together.map((batch) => batch.map(({ traceId }) => traceId))).toEqual([["old"]]);
      expect(evaluations.map(({ traceId }) => traceId).toSorted()).toEqual(["old", "recent"]);
    });

    /** @scenario "An evaluation of a recent trace imported twice is reported once" */
    it("records only the evaluation of a recent trace that is not there yet", async () => {
      const { send, recorded, evaluations } = door();
      const recent = (...ids: string[]) =>
        traceOf({
          id: "recent",
          startedAt: at("2026-12-10T12:00:00Z"),
          evaluations: ids.map((id) => ({ evaluation_id: id, name: "Tone", passed: true })),
        });
      await send(recent("known"));
      for (const { traceId, evaluationId, occurredAt } of evaluations) {
        recorded.seedEvaluation({
          tenantId: "project-1",
          traceId: traceId ?? "",
          evaluationId,
          occurredAt,
        });
      }

      const results = await send(recent("known", "new"));

      expect(results.map(({ status }) => status)).toEqual(["imported"]);
      expect(evaluations.map(({ evaluationId }) => evaluationId)).toEqual(["known", "new"]);
    });

    /** @scenario "The first trace of an empty project goes the normal way" */
    it("records the first trace of an empty project on its own", async () => {
      const { send, history, spans } = door({ hasTraces: false });

      await send(traceOf({ id: "first" }), traceOf({ id: "second" }));

      expect(history.map(({ traceId }) => traceId)).toEqual(["second"]);
      expect(spans.map(({ span }) => span.traceId).toSorted()).toEqual(["first", "second"]);
    });

    /** @scenario "Evaluations that could not be sent together fail their traces" */
    it("fails the traces whose evaluations were refused", async () => {
      const { send } = door({ importFails: true });

      const results = await send(
        traceOf({ id: "evaluated", ...evaluated("evaluated") }),
        traceOf({ id: "plain" }),
      );

      expect(results.map(({ status }) => status)).toEqual(["failed", "imported"]);
    });
  });

  describe("when a trace has very many parts", () => {
    const evaluationsOf = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ evaluation_id: `e-${index}`, name: "Tone" }));

    /** @scenario "A trace with very many parts does not flood the queue" */
    it("records its evaluations in groups", async () => {
      const { send, evaluations, recording } = door();

      const [result] = await send(
        traceOf({ startedAt: at("2026-12-19T12:00:00Z"), evaluations: evaluationsOf(120) }),
      );

      expect(result).toMatchObject({ status: "imported" });
      expect(evaluations).toHaveLength(120);
      expect(recording.most).toBe(50);
    });

    /** @scenario "A trace with very many parts does not flood the queue" */
    it("rejects one past the limit, naming it", async () => {
      const { send, spans } = door();

      const [result] = await send(traceOf({ evaluations: evaluationsOf(10_000) }));

      expect(result).toMatchObject({ status: "rejected" });
      expect(result?.error).toContain("at most 10000");
      expect(spans).toEqual([]);
    });
  });

  describe("when asking the plan fails", () => {
    /** @scenario "A failure to ask the plan is not a full month" */
    it("fails the request, so the sender tries again", async () => {
      const { send, spans } = door({ planFailure: new Error("no organization read") });

      await expect(send(traceOf({ startedAt: at("2026-12-01T00:00:00Z") }))).rejects.toThrow(
        "no organization read",
      );
      expect(spans).toEqual([]);
    });
  });

  describe("when a trace runs into the current month", () => {
    /** @scenario "A trace that runs into the current month asks the plan" */
    it("counts it for a span or an event of this month", async () => {
      const { send } = door({ monthIsFull: true });
      const old = traceOf({ id: "span", startedAt: at("2026-11-30T23:59:59Z") });
      const [first] = old.spans as Record<string, unknown>[];
      const late = {
        started_at: at("2026-12-01T00:00:01Z"),
        finished_at: at("2026-12-01T00:00:02Z"),
      };

      const results = await send(
        { ...old, spans: [first, { ...first, span_id: "late", timestamps: late }] },
        traceOf({
          id: "event",
          startedAt: at("2026-11-30T23:59:59Z"),
          events: [{ event_id: "e", event_type: "thumbs_up_down", timestamp: late.started_at }],
        }),
      );

      expect(results.map(({ status, counted }) => [status, counted])).toEqual([
        ["over_limit", true],
        ["over_limit", true],
      ]);
    });
  });

  describe("when the plan's month is full", () => {
    /** @scenario "Imported traces of earlier months do not count towards the plan" */
    it("imports traces of earlier months without asking the plan, and logs how many", async () => {
      const { send, assertWithinAllowance, logger } = door({ monthIsFull: true });

      const results = await send(
        traceOf({ id: "a" }),
        traceOf({ id: "b", startedAt: at("2026-11-30T23:59:59Z") }),
      );

      expect(results.map(({ status, counted }) => [status, counted])).toEqual([
        ["imported", false],
        ["imported", false],
      ]);
      expect(assertWithinAllowance).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        { projectId: "project-1", uncountedTraces: 2, countedTraces: 0, refusedTraces: 0 },
        expect.any(String),
      );
    });

    /** @scenario "Imported traces of the current month count like any other" */
    it("refuses the current month's trace and imports the older one", async () => {
      const { send, spans } = door({ monthIsFull: true });

      const results = await send(
        traceOf({ id: "current", startedAt: at("2026-12-01T00:00:00Z") }),
        traceOf({ id: "older" }),
      );

      expect(results).toEqual([
        {
          trace_id: "current",
          status: "over_limit",
          counted: true,
          error: "Monthly limit of 1000 traces reached",
        },
        { trace_id: "older", status: "imported", counted: false },
      ]);
      expect(spans.map(({ span }) => span.traceId)).toEqual(["older"]);
    });
  });
});

describe("given old traces that may have been sent before", () => {
  const evaluations = [{ evaluation_id: "e", name: "Faithfulness", score: 1 }];
  const old = traceOf({ id: "old", evaluations });

  describe("when a trace is sent again while it is queued", () => {
    /** @scenario "A trace sent again while it is queued is not queued twice" */
    it("queues nothing more, unless the trace holds more", async () => {
      const { send, history, evaluations: recorded } = door();
      await send(old);

      const [again] = await send(old);

      expect(again?.status).toBe("imported");
      expect(history).toHaveLength(1);
      expect(recorded).toHaveLength(1);

      const event = { event_id: "u", event_type: "thumbs_up_down", timestamp: TWO_YEARS_AGO };
      await send({ ...old, events: [event] });

      expect(history).toHaveLength(2);
    });

    /** @scenario "A trace sent again while it is queued is not queued twice" */
    it("queues one with as many spans of which one is new", async () => {
      const { send, history } = door();
      const [first] = traceOf({ id: "old" }).spans as Record<string, unknown>[];
      const other = { ...old, spans: [{ ...first, span_id: "another-span" }] };

      const together = await send(old, other);
      await send(old);

      expect(together.map(({ status }) => status)).toEqual(["failed", "failed"]);
      expect(history.flatMap(({ spans }) => spans.map(({ span }) => span.spanId))).toEqual([
        "another-span",
        "old-span",
      ]);
    });

    /** @scenario "A trace sent again while it is queued is not queued twice" */
    it("queues two versions in one request one after the other", async () => {
      const { send, history } = door();
      const longer = traceOf({ id: "old" });

      const first = await send(old, longer);
      const second = await send(old, longer);

      expect(first.map(({ status }) => status)).toEqual(["failed", "failed"]);
      expect(second.map(({ status }) => status)).toEqual(["imported", "imported"]);
      expect(history).toHaveLength(2);
    });
  });

  describe("when another request is still sending it", () => {
    /** @scenario "A trace another request is sending waits for its answer" */
    it("answers failed and queues nothing", async () => {
      const claims = MemoryTraceImportClaimRepository.create();
      vi.spyOn(claims, "claim").mockResolvedValue(["sending"]);
      const { send, spans } = door({ claims });

      const [answer] = await send(old);

      expect(answer?.status).toBe("failed");
      expect(spans).toEqual([]);
    });
  });

  describe("when its spans were not queued the first time", () => {
    /** @scenario "A trace that was not queued can be sent again at once" */
    it("queues them the second time", async () => {
      let isDown = true;
      const { send, history } = door({
        ingest: () => ({ status: isDown ? "failed" : "collected" }),
      });

      const [first] = await send(old);
      isDown = false;
      const [second] = await send(old);

      expect([first?.status, second?.status]).toEqual(["failed", "imported"]);
      expect(history).toHaveLength(2);
    });
  });

  describe("when its evaluations were not queued the first time", () => {
    /** @scenario "Evaluations that were not queued are sent again without their spans" */
    it("queues only those the second time", async () => {
      const claims = MemoryTraceImportClaimRepository.create();
      const [first] = await door({ claims, importFails: true }).send(old);
      const { send, spans, evaluations: recorded } = door({ claims });

      const [second] = await send(old);

      expect([first?.status, second?.status]).toEqual(["failed", "imported"]);
      expect(spans).toEqual([]);
      expect(recorded).toHaveLength(1);
    });
  });

  describe("when Redis does not answer", () => {
    /** @scenario "An import works when Redis does not answer" */
    it("queues the traces each time, and answers them as imported", async () => {
      const down = async () => {
        throw new Error("redis down");
      };
      const claims = RedisTraceImportClaimRepository.create({
        connection: memoryRedisDouble({ script: { set: down, get: down, eval: down, info: down } }),
        logger: { warn: () => undefined },
      });
      const { send, history, evaluations: recorded } = door({ claims });

      const answers = [...(await send(old)), ...(await send(old))];

      expect(answers.map(({ status }) => status)).toEqual(["imported", "imported"]);
      expect(history).toHaveLength(2);
      expect(recorded).toHaveLength(2);
    });
  });

  describe("when Redis is nearly full", () => {
    /** @scenario "An import waits while Redis is nearly full" */
    it("refuses the request with the time to wait, and queues nothing", async () => {
      const claims = MemoryTraceImportClaimRepository.create();
      const memoryUse = vi.spyOn(claims, "getMemoryUse").mockResolvedValue(0.81);
      const { send, spans } = door({ claims });

      await expect(send(old)).rejects.toMatchObject({
        code: "service_unavailable",
        httpStatus: 503,
        meta: { retryAfterMs: 30_000 },
      });
      expect(spans).toEqual([]);

      memoryUse.mockResolvedValue(0.8);
      expect((await send(old))[0]?.status).toBe("imported");
    });
  });
});
