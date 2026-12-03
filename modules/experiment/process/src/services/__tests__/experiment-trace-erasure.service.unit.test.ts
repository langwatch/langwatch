/**
 * Experiment's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender, OwnEventStore } from "@langwatch/eventing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordExperimentTraceRowsErasedCommandData,
  RecordExperimentTraceRowsEraseFailedCommandData,
} from "../../eventing/experiment-trace-erasure.pipeline.ts";
import type { ExperimentRunCell } from "../../rules/experiment-run-erasure.rules.ts";
import { ExperimentTraceErasureService } from "../experiment-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-1"],
  chunk: { index: 0, count: 1 },
};

function recorder<Payload>(sent: Payload[]): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

function serviceOver({
  eraseTraces,
  cells = [],
  steps = [],
  stored = [],
  logged = [],
  recorded = [],
  lookups = [],
}: {
  eraseTraces: (input: { tenantId: string; traceIds: readonly string[] }) => Promise<void>;
  cells?: ExperimentRunCell[];
  steps?: unknown[];
  stored?: readonly unknown[];
  logged?: readonly string[];
  recorded?: unknown[];
  lookups?: unknown[];
}) {
  const erased: RecordExperimentTraceRowsErasedCommandData[] = [];
  const failed: RecordExperimentTraceRowsEraseFailedCommandData[] = [];
  const service = ExperimentTraceErasureService.create({
    rows: {
      eraseTraces,
      findCellsOfTraces: async () => cells,
      eraseVerdicts: async (input) => {
        steps.push({ eraseVerdicts: input });
      },
    },
  });
  service.connect({
    recordTraceRowsErased: recorder(erased),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  service.bindRunEvents(runEventStore({ steps, stored, logged, lookups }));
  service.bindErasureEvents(erasureEventStore({ steps, recorded }));
  return { service, erased, failed };
}

/** The run pipeline's store: `logged` is what the event log finds by trace. */
function runEventStore({
  steps,
  stored,
  logged,
  lookups,
}: {
  steps: unknown[];
  stored: readonly unknown[];
  logged: readonly string[];
  lookups: unknown[];
}): OwnEventStore {
  return {
    append: async () => {},
    findAggregates: async () => [],
    findAggregateIdsOfTraces: async (input) => {
      lookups.push(input);
      return logged;
    },
    read: async ({ accepts }) => stored.filter(accepts),
    erase: async (input) => {
      steps.push({ erase: input });
    },
    rebuild: async (input) => {
      steps.push({ rebuild: input });
    },
  };
}

/** The erasure's own store, over the events earlier attempts recorded. */
function erasureEventStore({
  steps,
  recorded,
}: {
  steps: unknown[];
  recorded: unknown[];
}): OwnEventStore {
  return {
    findAggregates: async () => [],
    append: async ({ events }) => {
      recorded.push(...events);
      steps.push({ found: events.map((event) => event.data) });
    },
    read: async ({ accepts }) => recorded.filter(accepts),
  };
}

const refused = async (): Promise<void> => {
  throw new Error("ClickHouse refused the delete");
};

describe("ExperimentTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("erases the project's run items, then records the chunk", async () => {
      const erasing: { tenantId: string; traceIds: readonly string[] }[] = [];
      const { service, erased, failed } = serviceOver({
        eraseTraces: async (input) => {
          expect(erased).toEqual([]);
          erasing.push(input);
        },
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(erasing).toEqual([{ tenantId: "project-1", traceIds: ["trace-1"] }]);
      expect(erased).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          erasedTraceCount: 1,
        },
      ]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the traces are results of a run", () => {
    const cell = { experimentId: "exp", runId: "run", index: 3, targetId: "target-a" };
    const found = { requestId: "request-1", projectId: "project-1", chunkIndex: 0 };
    const verdict = ({
      id,
      ...data
    }: { id: string; index: number; targetId: string } & Record<string, unknown>) => ({
      id,
      aggregateId: "exp:run",
      type: "lw.experiment_run.evaluator_result",
      data: { runId: "run", experimentId: "exp", evaluatorId: "judge", ...data },
    });
    const stored = [
      { id: "started", aggregateId: "exp:run", type: "lw.experiment_run.started", data: {} },
      verdict({ id: "own", index: 3, targetId: "target-a", inputs: { output: "secret" } }),
      verdict({ id: "other-row", index: 4, targetId: "target-a" }),
      verdict({ id: "other-target", index: 3, targetId: "target-b", inputs: { output: "fine" } }),
      verdict({
        id: "comparison",
        index: 3,
        targetId: "comparison",
        inputs: { candidates: [{ id: "A", output: "secret" }] },
      }),
      verdict({
        id: "other-comparison",
        index: 4,
        targetId: "comparison",
        inputs: { candidates: [{ id: "A", output: "fine" }] },
      }),
    ];

    /** @scenario The erasure job erases a run's results of the traces and the verdicts on them */
    it("erases the verdicts, then the traces' events, refolds the run, and drops rows last", async () => {
      const steps: unknown[] = [];
      const { service, erased } = serviceOver({
        cells: [cell],
        steps,
        stored,
        eraseTraces: async (input) => {
          steps.push({ eraseTraces: input });
        },
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      const run = { tenantId: "project-1", aggregateIds: ["exp:run"] };
      expect(steps).toEqual([
        { found: [{ ...found, runKeys: ["exp:run"] }] },
        { erase: { ...run, eventIds: ["own", "comparison"] } },
        { eraseVerdicts: { tenantId: "project-1", cells: [cell] } },
        { erase: { ...run, traceIdPath: ["traceId"], traceIds: ["trace-1"] } },
        { rebuild: run },
        { eraseTraces: { tenantId: "project-1", traceIds: ["trace-1"] } },
      ]);
      expect(erased).toHaveLength(1);
    });

    it("looks the event log up from the chunk's own time floor", async () => {
      const lookups: unknown[] = [];
      const { service } = serviceOver({ lookups, eraseTraces: async () => {} });

      await service.eraseMarkedTraces({
        marked: { ...marked, tracesFromMs: 1_700_000_000_000 },
        markedEventId: "event-1",
      });

      expect(lookups).toEqual([
        {
          tenantId: "project-1",
          traceIdPath: ["traceId"],
          traceIds: ["trace-1"],
          receivedAtFromMs: 1_700_000_000_000,
        },
      ]);
    });

    /** @scenario The erasure job erases the results of a run recorded without an experiment */
    it("finds a run without rows in the event log, and its cells in its results", async () => {
      const steps: unknown[] = [];
      const { service } = serviceOver({
        steps,
        logged: ["exp:run"],
        stored: [
          ...stored,
          {
            id: "result",
            aggregateId: "exp:run",
            type: "lw.experiment_run.target_result",
            data: { index: 3, targetId: "target-a", traceId: "trace-1" },
          },
        ],
        eraseTraces: async () => {},
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      const run = { tenantId: "project-1", aggregateIds: ["exp:run"] };
      expect(steps).toContainEqual({ erase: { ...run, eventIds: ["own", "comparison"] } });
      expect(steps).toContainEqual({ eraseVerdicts: { tenantId: "project-1", cells: [cell] } });
    });

    /** @scenario A retry still rebuilds a run whose events naming the traces are already erased */
    it("rebuilds the runs an earlier attempt of the chunk recorded, recording none again", async () => {
      const recorded: unknown[] = [];
      const first = serviceOver({ logged: ["run"], recorded, eraseTraces: refused });
      await expect(
        first.service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      const steps: unknown[] = [];
      const { service, erased } = serviceOver({ steps, recorded, eraseTraces: async () => {} });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 2 });

      expect(recorded).toHaveLength(1);
      expect(steps).toContainEqual({ rebuild: { tenantId: "project-1", aggregateIds: ["run"] } });
      expect(erased).toHaveLength(1);
    });

    it("throws rather than recording erased when the process holds no store that erases", async () => {
      const { service, erased } = serviceOver({ cells: [cell], eraseTraces: refused });
      service.bindRunEvents(undefined);

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow(/event store that erases/);
      expect(erased).toEqual([]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("does nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

      await service.eraseMarkedTraces({
        marked: { ...marked, owners: ["someone-else"] },
        markedEventId: "event-1",
      });

      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

      await service.eraseMarkedTraces({
        marked,
        markedEventId: "event-1",
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(erased).toEqual([]);
      expect(failed).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          traceIds: ["trace-1"],
          markedEventId: "event-1",
          reason: "ClickHouse refused the delete",
        },
      ]);
    });
  });
});
