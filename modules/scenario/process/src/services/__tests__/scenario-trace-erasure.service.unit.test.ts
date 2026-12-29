/**
 * Scenario's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * simulation runs and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
  SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
  SIMULATION_RUN_EVENT_TYPES,
} from "@langwatch/scenario-contract";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { simulationRunState } from "../../__tests__/support/simulation-run-state.fixture.ts";
import { scenarioTraceRunsFoundEventSchema } from "../../eventing/scenario-trace-erasure.pipeline.ts";
import { MemorySimulationRunProcessingRepository } from "../../repositories/memory/memory.simulation-run-processing.repository.ts";
import { MemorySimulationRepository } from "../../repositories/memory/memory.simulation.repository.ts";
import { ScenarioTraceErasureService } from "../scenario-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

/** Two runs of the erased trace, one naming it only on a message, and two runs that stay. */
const SEEDED = [
  { projectId: "project-1", runId: "run-of-trace", traceId: "trace-erased", on: "run" },
  { projectId: "project-1", runId: "run-of-message", traceId: "trace-erased", on: "message" },
  { projectId: "project-1", runId: "run-kept", traceId: "trace-kept", on: "run" },
  { projectId: "project-2", runId: "run-of-trace", traceId: "trace-erased", on: "run" },
] as const;
const ALL = SEEDED.map(({ projectId, runId }) => `${projectId}/${runId}`);
const OTHERS = ["project-1/run-kept", "project-2/run-of-trace"];

type MemoryRuns = MemorySimulationRunProcessingRepository["runs"];

/** The runs while they refuse deletes, as an unreachable ClickHouse does. */
class FailingSimulations extends MemorySimulationRepository {
  refuses = true;

  static override create({ runs }: { runs: MemoryRuns }): FailingSimulations {
    return new FailingSimulations(runs);
  }

  override async eraseRuns(input: { tenantId: string; runIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseRuns(input);
  }
}

async function seeded({
  rowsOver = (runs) => MemorySimulationRepository.create({ runs }),
}: { rowsOver?: (runs: MemoryRuns) => MemorySimulationRepository } = {}) {
  const eventing = MemoryEventing.create();
  const processing = MemorySimulationRunProcessingRepository.create();
  for (const { projectId, runId, traceId, on } of SEEDED) {
    await processing.runStateStore().store(
      simulationRunState({
        ScenarioRunId: runId,
        TraceIds: on === "run" ? [traceId] : [],
        Messages: [
          {
            Id: "message-1",
            Role: "user",
            Content: "personal data",
            TraceId: on === "message" ? traceId : "",
            Rest: "",
          },
        ],
      }),
      { tenantId: createTenantId(projectId), aggregateId: runId },
    );
    await eventing.seedEvent({
      tenantId: projectId,
      aggregateType: "simulation_run",
      aggregateId: runId,
      id: `${projectId}-${runId}-started`,
      type: SIMULATION_RUN_EVENT_TYPES.STARTED,
      data: { scenarioRunId: runId },
    });
  }

  const service = ScenarioTraceErasureService.create({
    rows: rowsOver(processing.runs),
    retention: { resolve: () => Promise.resolve(null) },
  });
  service.bindRunEvents(
    eventing.ownEventStore({ name: "simulation_processing", aggregateType: "simulation_run" }),
  );
  service.bindErasureEvents(eventing.ownEventStore(service.pipeline.metadata));
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = async () => {
    const streams = await Promise.all(
      SEEDED.map(({ projectId, runId }) =>
        eventing.eventsOf({
          tenantId: projectId,
          aggregateType: "simulation_run",
          aggregateId: runId,
        }),
      ),
    );
    return {
      runs: processing.runs
        .findForTenants({ tenantIds: ["project-1", "project-2"] })
        .map((run) => `${run.tenantId}/${run.data.ScenarioRunId}`),
      events: streams.flat().map((event) => `${event.tenantId}/${event.aggregateId}`),
    };
  };
  const recorded = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: SCENARIO_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  const isFound = (event: unknown) => scenarioTraceRunsFoundEventSchema.validate(event);
  const stream = (runId: string) => ({
    tenantId: "project-1",
    aggregateType: "simulation_run",
    aggregateId: runId,
  });
  return {
    service,
    left,
    facts: async () => (await recorded()).filter((event) => !isFound(event)),
    found: async () => (await recorded()).filter(isFound),
    /** Stores a run's event whose projection was refused: no row of the run names its trace. */
    storeUnprojected: (runId: string, data: Record<string, unknown>) =>
      eventing.seedEvent({
        ...stream(runId),
        id: `${runId}-unprojected`,
        type: SIMULATION_RUN_EVENT_TYPES.MESSAGE_SNAPSHOT,
        data: { scenarioRunId: runId, messages: [{ content: "personal data" }], ...data },
      }),
    storedOf: async (runId: string) => (await eventing.eventsOf(stream(runId))).length,
  };
}

const erasedFact = {
  type: SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("ScenarioTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no run or run event of them, keeps every other, and records the chunk", async () => {
      const { service, left, facts } = await seeded();
      expect(await left()).toEqual({ runs: ALL, events: ALL });

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual({ runs: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual({ runs: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("given an event was stored and its projection was refused", () => {
    /** @scenario An owner's stored event is erased although its projection was refused */
    it("erases the events of runs no row ties to the trace", async () => {
      const { service, facts, storeUnprojected, storedOf } = await seeded();
      await storeUnprojected("run-naming-one", { traceId: "trace-erased" });
      await storeUnprojected("run-naming-many", { traceIds: ["trace-kept", "trace-erased"] });
      await storeUnprojected("run-of-kept", { traceIds: ["trace-kept"] });

      await service.eraseMarkedTraces(delivery);

      expect(await storedOf("run-naming-one")).toBe(0);
      expect(await storedOf("run-naming-many")).toBe(0);
      expect(await storedOf("run-of-kept")).toBe(1);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    /** @scenario A retry still finds what an earlier attempt erased the events of */
    it("erases the run's row on a retry, once the event naming the trace is gone", async () => {
      const refusing: FailingSimulations[] = [];
      const { service, left, found, storeUnprojected } = await seeded({
        rowsOver: (runs) => {
          const rows = FailingSimulations.create({ runs });
          refusing.push(rows);
          return rows;
        },
      });
      await storeUnprojected("run-kept", { traceIds: ["trace-refused"] });
      const refused = { ...delivery, marked: { ...marked, traceIds: ["trace-refused"] } };
      await expect(service.eraseMarkedTraces(refused)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await found()).toMatchObject([{ data: { chunkIndex: 0, runIds: ["run-kept"] } }]);

      for (const rows of refusing) rows.refuses = false;
      await service.eraseMarkedTraces({ ...refused, deliveryAttempt: 2 });

      expect((await left()).runs).toEqual(ALL.filter((run) => run !== "project-1/run-kept"));
      expect(await found()).toHaveLength(1);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(await left()).toEqual({ runs: ALL, events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws and keeps the runs rather than recording erased", async () => {
      const { service, left, facts } = await seeded();
      service.bindRunEvents(undefined);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/event store that erases/);

      expect(await left()).toEqual({ runs: ALL, events: ALL });
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry still finds the runs to erase", async () => {
      const refusing: FailingSimulations[] = [];
      const { service, left, facts } = await seeded({
        rowsOver: (runs) => {
          const rows = FailingSimulations.create({ runs });
          refusing.push(rows);
          return rows;
        },
      });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual({ runs: ALL, events: OTHERS });
      expect(await facts()).toEqual([]);

      for (const rows of refusing) rows.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual({ runs: OTHERS, events: OTHERS });
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, facts } = await seeded({
        rowsOver: (runs) => FailingSimulations.create({ runs }),
      });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });

  describe("when trace's marked chunk is scheduled", () => {
    /** @scenario The erasure starts only once every process knows of it */
    it("runs 60 seconds later, when every process knows of the mark", async () => {
      const {
        service: { pipeline },
      } = await seeded();

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
