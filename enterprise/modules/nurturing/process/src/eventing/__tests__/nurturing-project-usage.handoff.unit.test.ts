// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * A missed hand-off onto nurturing's usage lanes, on a live eventing runtime: the owner pipelines
 * as stand-ins, a queue whose send fails once (refused, or staged with its reply lost), and the
 * runtime's own hand-off outbox re-driving the lane.
 * Spec: enterprise/modules/nurturing/specs/project-usage.feature
 */
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSourcing,
  HANDOFF_PROCESS_NAME,
} from "@langwatch/eventing";
import {
  EventStoreMemory,
  InMemoryProcessStore,
  testEventSchema,
} from "@langwatch/eventing/testing";
import {
  SCENARIO_CREATED_EVENT_TYPE,
  SIMULATION_RUN_EVENT_TYPES,
  SIMULATION_SET_CREATED_EVENT_TYPE,
} from "@langwatch/scenario-contract";
import {
  FIRST_TRACE_RECORDED_EVENT_TYPE,
  TRACE_FAILED_EVENT_TYPE,
  TRACE_RECEIVED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { MemoryNurturingMilestonesRepository } from "../../repositories/memory/memory.nurturing-milestones.repository.ts";
import { MemoryNurturingProjectUsageRepository } from "../../repositories/memory/memory.nurturing-project-usage.repository.ts";
import { MemoryNurturingTraceDayRepository } from "../../repositories/memory/memory.nurturing-trace-day.repository.ts";
import { traceDayKeyOf } from "../../rules/nurturing-trace-day.rules.ts";
import {
  NURTURING_LAST_TRACES_PROJECTION_NAME,
  NURTURING_PROJECT_USAGE_PIPELINE_NAME,
  NURTURING_TRACE_DAY_FAILURES_PROJECTION_NAME,
  nurturingLastTracesMap,
  nurturingProjectUsagePeerFold,
  nurturingTraceDayFailuresFold,
} from "../nurturing-project-usage.pipeline.ts";

const PROJECT = "project-1";
const NOON = Date.UTC(2026, 10, 20, 12);
const DAY_MS = 24 * 60 * 60 * 1000;
const VERSION = "2026-11-01";
/** Above vitest's 1s default: a re-drive runs the outbox, then the lane's own job. */
const WAIT = { timeout: 10_000 } as const;

/** trace's, scenario's and simulation's own pipeline names, as the peer lanes find them. */
const OWNERS = {
  scenario: { name: "scenario", aggregateType: "scenario" },
  simulation: { name: "simulation_processing", aggregateType: "simulation_run" },
  milestones: { name: "trace_project_milestones", aggregateType: "trace_project_milestone" },
} as const;
type Owner = keyof typeof OWNERS;

const laneOf = (projection: string) => `${NURTURING_PROJECT_USAGE_PIPELINE_NAME}.${projection}`;
const SCENARIO_LANE = laneOf("scenarioUsage");
const SIMULATION_LANE = laneOf("simulationUsage");
const FAILURES_LANE = laneOf(NURTURING_TRACE_DAY_FAILURES_PROJECTION_NAME);
const LAST_TRACES_LANE = laneOf(NURTURING_LAST_TRACES_PROJECTION_NAME);

/** How the queue fails one lane's next staging: refused outright, or staged with its reply lost. */
type Fault = Readonly<{ lane: string; staged: boolean }>;

/** One owner fact as its pipeline appends it. */
type OwnerFact = Readonly<{
  owner: Owner;
  id: string;
  aggregateId: string;
  type: string;
  createdAt: number;
  idempotencyKey?: string;
  data: Record<string, unknown>;
}>;

const simulationSetCreated = ({
  id,
  setId,
}: Readonly<{ id: string; setId: string }>): OwnerFact => ({
  owner: "scenario",
  id,
  aggregateId: `scenario-set:${setId}`,
  type: SIMULATION_SET_CREATED_EVENT_TYPE,
  createdAt: NOON,
  data: { scenarioSetId: setId, projectId: PROJECT, occurredAt: NOON },
});

const scenarioRunFinished = ({ id, at }: Readonly<{ id: string; at: number }>): OwnerFact => ({
  owner: "simulation",
  id,
  aggregateId: `scenariorun_${id}`,
  type: SIMULATION_RUN_EVENT_TYPES.FINISHED,
  createdAt: at,
  data: { scenarioRunId: `scenariorun_${id}` },
});

/** trace's trace_failed, once per trace, keyed as trace keys it. */
const traceFailed = ({
  traceId,
  at = NOON,
}: Readonly<{ traceId: string; at?: number }>): OwnerFact => ({
  owner: "milestones",
  id: `failed-${traceId}`,
  aggregateId: `${PROJECT}:${traceId}`,
  type: TRACE_FAILED_EVENT_TYPE,
  createdAt: at,
  idempotencyKey: `${PROJECT}:trace_failed:${traceId}`,
  data: { tenantId: PROJECT, projectId: PROJECT, traceId, occurredAt: at },
});

const traceReceived = ({ id, at }: Readonly<{ id: string; at: number }>): OwnerFact => ({
  owner: "milestones",
  id,
  aggregateId: PROJECT,
  type: TRACE_RECEIVED_EVENT_TYPE,
  createdAt: at,
  data: {
    tenantId: PROJECT,
    projectId: PROJECT,
    userId: "admin-1",
    occurredAt: at,
    organizationId: "org-1",
  },
});

/** An owner pipeline as a stand-in: its event types with any data; the lanes parse it. */
function ownerPipeline(owner: Owner, eventTypes: readonly string[]) {
  const { name, aggregateType } = OWNERS[owner];
  return definePipeline({ name, aggregate: defineAggregate({ type: aggregateType }) })
    .withEvents(eventTypes.map((type) => testEventSchema(type, z.unknown())))
    .build();
}

/** Every worker a test started, closed after it whether it passed or not. */
const running: EventSourcing[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((eventSourcing) => eventSourcing.close()));
});

/**
 * A worker of this release with the hand-off outbox: scenario's, simulation's and trace's
 * pipelines as stand-ins, the scenario and simulation usage folds, the failed-trace fold and the
 * last-trace map, over the memory twins. The outbox is paused until `redrive`.
 */
function handoffWorker() {
  const processStore = InMemoryProcessStore.createForTesting();
  const usage = MemoryNurturingProjectUsageRepository.create();
  const traceDays = MemoryNurturingTraceDayRepository.create();
  const milestones = MemoryNurturingMilestonesRepository.create();
  const eventSourcing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore,
  });
  const owners = {
    scenario: eventSourcing.register(
      ownerPipeline("scenario", [SCENARIO_CREATED_EVENT_TYPE, SIMULATION_SET_CREATED_EVENT_TYPE]),
    ),
    simulation: eventSourcing.register(
      ownerPipeline("simulation", [SIMULATION_RUN_EVENT_TYPES.FINISHED]),
    ),
    milestones: eventSourcing.register(
      ownerPipeline("milestones", [
        FIRST_TRACE_RECORDED_EVENT_TYPE,
        TRACE_RECEIVED_EVENT_TYPE,
        TRACE_FAILED_EVENT_TYPE,
      ]),
    ),
  };
  eventSourcing.register(
    definePipeline({
      name: NURTURING_PROJECT_USAGE_PIPELINE_NAME,
      aggregate: defineAggregate({ type: "nurturing_project_usage_view" }),
    })
      .withEvents([])
      .withPeerFoldProjection(nurturingProjectUsagePeerFold({ owner: "scenario", store: usage }))
      .withPeerFoldProjection(nurturingProjectUsagePeerFold({ owner: "simulation", store: usage }))
      .withPeerFoldProjection(nurturingTraceDayFailuresFold(traceDays.forSource("failures")))
      .withPeerMapProjection(nurturingLastTracesMap(milestones))
      .build(),
  );
  eventSourcing.startConsumers();
  running.push(eventSourcing);
  // Held until the test has set the scene, so the re-drive runs exactly when it says.
  eventSourcing.processRuntime.pause();

  let fault: Fault | undefined;
  const queue = eventSourcing.globalQueue;
  if (!queue) throw new Error("the runtime has no shared queue");
  const stage = queue.sendBatch.bind(queue);
  vi.spyOn(queue, "sendBatch").mockImplementation(async (payloads, options) => {
    const failing = fault;
    if (!failing || !payloads.some(({ __jobName }) => __jobName === failing.lane)) {
      return stage(payloads, options);
    }
    fault = undefined;
    if (failing.staged) await stage(payloads, options);
    throw new Error("queue unreachable");
  });

  const record = async (fact: OwnerFact) => {
    const { owner, ...event } = fact;
    await owners[owner].service.storeEvents(
      [
        {
          ...event,
          aggregateType: OWNERS[owner].aggregateType,
          tenantId: createTenantId(PROJECT),
          occurredAt: fact.createdAt,
          version: VERSION,
        },
      ],
      { tenantId: createTenantId(PROJECT) },
    );
  };
  /** The hand-off row a fact's failed staging left, if any. */
  const handoffOf = async (fact: OwnerFact) => {
    const [row] = await processStore.findMessagesByRef({
      ref: {
        processName: HANDOFF_PROCESS_NAME,
        projectId: PROJECT,
        processKey: `${OWNERS[fact.owner].name}:${fact.aggregateId}`,
      },
    });
    return row;
  };
  /** Starts the hand-off outbox and waits until the fact's row is no longer pending. */
  const redrive = async (fact: OwnerFact) => {
    eventSourcing.processRuntime.resume();
    eventSourcing.notifyOutbox(HANDOFF_PROCESS_NAME);
    await vi.waitFor(async () => expect((await handoffOf(fact))?.status).not.toBe("pending"), WAIT);
    return (await handoffOf(fact))?.status;
  };
  const usageOf = async (owner: "scenario" | "simulation") => {
    const read = await usage.forOwner(owner).get(PROJECT, {
      aggregateId: PROJECT,
      tenantId: createTenantId(PROJECT),
      key: PROJECT,
    });
    return read.kind === "folded" ? read.state : null;
  };
  const failuresOf = async (day = "2026-11-20") => {
    const key = traceDayKeyOf({ projectId: PROJECT, day });
    const read = await traceDays
      .forSource("failures")
      .get(key, { aggregateId: key, tenantId: createTenantId(PROJECT), key });
    return read.kind === "folded"
      ? { errorCount: read.state.errorCount, lastFailedTraceAt: read.state.lastFailedTraceAt }
      : { errorCount: 0, lastFailedTraceAt: null };
  };
  return {
    eventSourcing,
    milestones,
    record,
    handoffOf,
    redrive,
    usageOf,
    failuresOf,
    failNextStaging: (next: Fault) => {
      fault = next;
    },
  };
}

describe("given nurturing's keyed usage lanes on a worker with the hand-off outbox", () => {
  describe("when a lane's staging is refused and the outbox re-drives it", () => {
    /** @scenario "A usage lane that missed a fact gets the one fact re-sent, not a rebuild" */
    it("re-sends a missed simulation_set_created onto scenarioUsage and folds it", async () => {
      const worker = handoffWorker();
      const fact = simulationSetCreated({ id: "set-created-1", setId: "set-1" });
      worker.failNextStaging({ lane: SCENARIO_LANE, staged: false });

      await worker.record(fact);
      expect((await worker.handoffOf(fact))?.status).toBe("pending");
      expect(await worker.usageOf("scenario")).toBeNull();

      expect(await worker.redrive(fact)).toBe("dispatched");
      await vi.waitFor(
        async () => expect((await worker.usageOf("scenario"))?.simulationSetIds).toEqual(["set-1"]),
        WAIT,
      );
    });

    /** @scenario "A usage lane that missed a fact gets the one fact re-sent, not a rebuild" */
    it("re-sends a missed scenario run onto simulationUsage and folds it", async () => {
      const worker = handoffWorker();
      const fact = scenarioRunFinished({ id: "run-1", at: NOON });
      worker.failNextStaging({ lane: SIMULATION_LANE, staged: false });

      await worker.record(fact);
      expect((await worker.handoffOf(fact))?.status).toBe("pending");

      expect(await worker.redrive(fact)).toBe("dispatched");
      await vi.waitFor(
        async () =>
          expect(await worker.usageOf("simulation")).toMatchObject({
            hasScenarioRun: true,
            activeDays: ["2026-11-20"],
          }),
        WAIT,
      );
    });

    /** @scenario "A usage lane that missed a fact gets the one fact re-sent, not a rebuild" */
    it("re-sends a missed trace_failed onto traceDayFailures and counts it", async () => {
      const worker = handoffWorker();
      const fact = traceFailed({ traceId: "trace-1" });
      worker.failNextStaging({ lane: FAILURES_LANE, staged: false });

      await worker.record(fact);
      expect((await worker.handoffOf(fact))?.status).toBe("pending");
      expect((await worker.failuresOf()).errorCount).toBe(0);

      expect(await worker.redrive(fact)).toBe("dispatched");
      await vi.waitFor(
        async () =>
          expect(await worker.failuresOf()).toEqual({ errorCount: 1, lastFailedTraceAt: NOON }),
        WAIT,
      );
    });

    // Not this defect: a map's hand-off re-stages the event, it never asks for a rebuild.
    it("re-stages a missed trace fact onto the lastTraces map, as any map's", async () => {
      const worker = handoffWorker();
      const fact = traceReceived({ id: "trace-received-1", at: NOON });
      worker.failNextStaging({ lane: LAST_TRACES_LANE, staged: false });

      await worker.record(fact);
      expect((await worker.handoffOf(fact))?.status).toBe("pending");

      expect(await worker.redrive(fact)).toBe("dispatched");
      await vi.waitFor(
        async () =>
          expect(await worker.milestones.findLastTraceAt({ organizationId: "org-1" })).toBe(NOON),
        WAIT,
      );
    });
  });

  describe("when the staging landed but its reply was lost, and other facts folded since", () => {
    /** @scenario "A usage fact re-sent after it already folded is counted once" */
    it("keeps each simulation set once", async () => {
      const worker = handoffWorker();
      const lost = simulationSetCreated({ id: "set-created-1", setId: "set-1" });
      worker.failNextStaging({ lane: SCENARIO_LANE, staged: true });
      await worker.record(lost);
      await worker.record(simulationSetCreated({ id: "set-created-2", setId: "set-2" }));
      await vi.waitFor(
        async () =>
          expect((await worker.usageOf("scenario"))?.simulationSetIds).toEqual(["set-1", "set-2"]),
        WAIT,
      );

      expect(await worker.redrive(lost)).toBe("dispatched");
      // Same project, so the same ordered group: it folds after the re-sent fact.
      await worker.record(simulationSetCreated({ id: "set-created-3", setId: "set-3" }));

      await vi.waitFor(
        async () =>
          expect((await worker.usageOf("scenario"))?.simulationSetIds).toEqual([
            "set-1",
            "set-2",
            "set-3",
          ]),
        WAIT,
      );
    });

    /** @scenario "A usage fact re-sent after it already folded is counted once" */
    it("keeps each scenario run's day once", async () => {
      const worker = handoffWorker();
      const lost = scenarioRunFinished({ id: "run-1", at: NOON });
      worker.failNextStaging({ lane: SIMULATION_LANE, staged: true });
      await worker.record(lost);
      await worker.record(scenarioRunFinished({ id: "run-2", at: NOON + DAY_MS }));
      await vi.waitFor(
        async () => expect((await worker.usageOf("simulation"))?.activeDays).toHaveLength(2),
        WAIT,
      );

      expect(await worker.redrive(lost)).toBe("dispatched");
      await worker.record(scenarioRunFinished({ id: "run-3", at: NOON + 2 * DAY_MS }));

      await vi.waitFor(
        async () =>
          expect((await worker.usageOf("simulation"))?.activeDays).toEqual([
            "2026-11-20",
            "2026-11-21",
            "2026-11-22",
          ]),
        WAIT,
      );
    });

    /** @scenario "A usage fact re-sent after it already folded is counted once" */
    it("counts the failed trace once", async () => {
      const worker = handoffWorker();
      const lost = traceFailed({ traceId: "trace-1" });
      worker.failNextStaging({ lane: FAILURES_LANE, staged: true });
      await worker.record(lost);
      await worker.record(traceFailed({ traceId: "trace-2", at: NOON + 1000 }));
      await vi.waitFor(async () => expect((await worker.failuresOf()).errorCount).toBe(2), WAIT);

      expect(await worker.redrive(lost)).toBe("dispatched");
      // Same project and day, so the same ordered group: it folds after the re-sent fact.
      await worker.record(traceFailed({ traceId: "trace-3", at: NOON + 2000 }));

      // Waits for trace-3, which folds after the re-sent fact, before reading the count.
      await vi.waitFor(
        async () => expect((await worker.failuresOf()).lastFailedTraceAt).toBe(NOON + 2000),
        WAIT,
      );
      expect((await worker.failuresOf()).errorCount).toBe(3);
    });
  });
});
