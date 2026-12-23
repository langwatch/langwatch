import type { ProcessDefinition } from "@langwatch/eventing";
import { buildProcessDefinition, buildProcessManager } from "@langwatch/eventing";
import { TOPIC_CLUSTERING_STALE_RUN_MS } from "@langwatch/topic-contract";
import { describe, expect, it } from "vitest";

import {
  nextDailySlot,
  TOPIC_CLUSTERING_PROCESS_NAME,
  TOPIC_CLUSTERING_TRACE_SETTLE_MS,
} from "../../rules/topic-clustering-process.rules.ts";
import type { TopicClusteringProcessingEvent } from "../topic-clustering.events.ts";
import {
  buildTopicClusteringProcessEventView,
  topicClusteringProcessManager,
  type TopicClusteringProcessState,
} from "../topic-clustering.process.ts";

const PROJECT_ID = "project-1";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The EXACT definition the runtime mounts, so these tests cover the generated evolve rather
 * than a re-implementation.
 */
// buildProcessDefinition is untyped over State; the cast narrows the whole harness once.
const definition = buildProcessDefinition(
  buildProcessManager<TopicClusteringProcessingEvent>({
    name: TOPIC_CLUSTERING_PROCESS_NAME,
    applier: topicClusteringProcessManager({
      runPort: { runClusteringPage: () => Promise.reject(new Error("unused")) },
      commands: {
        recordClusteringRunStarted: () => Promise.reject(new Error("unused in evolve tests")),
        recordClusteringRunCompleted: () => Promise.reject(new Error("unused in evolve tests")),
        recordClusteringRunFailed: () => Promise.reject(new Error("unused in evolve tests")),
      },
      classifyError: () => ({ code: "internal", isUserActionable: false }),
      metrics: {
        incrementPageTotal: () => undefined,
        observePageDuration: () => undefined,
      },
      mayRunScheduledWork: () => Promise.reject(new Error("unused in evolve tests")),
    }),
  }).config,
) as ProcessDefinition<TopicClusteringProcessState>;

const initialState = definition.initialState;

const REF = {
  processName: TOPIC_CLUSTERING_PROCESS_NAME,
  projectId: PROJECT_ID,
  processKey: PROJECT_ID,
};

function makeEvent(overrides: {
  type: TopicClusteringProcessingEvent["type"];
  occurredAt?: number;
  data: unknown;
}): TopicClusteringProcessingEvent {
  return {
    id: `evt-${overrides.type}-${overrides.occurredAt ?? 1}`,
    aggregateId: PROJECT_ID,
    aggregateType: "topic_clustering",
    tenantId: PROJECT_ID,
    createdAt: overrides.occurredAt ?? 1_000,
    occurredAt: overrides.occurredAt ?? 1_000,
    version: "2026-07-17",
    ...overrides,
  } as TopicClusteringProcessingEvent;
}

function evolveEvent(
  previousState: TopicClusteringProcessState,
  event: TopicClusteringProcessingEvent,
  /** Handling instant; defaults to prompt delivery. Pass it to model lag. */
  now?: number,
) {
  return definition.evolve({
    previousState,
    input: {
      kind: "event",
      event: {
        eventId: event.id,
        eventType: event.type,
        occurredAt: event.occurredAt,
        tenantId: String(event.tenantId),
        projectId: String(event.tenantId),
        processKey: String(event.aggregateId),
        payload: buildTopicClusteringProcessEventView(event),
      },
      now: now ?? event.occurredAt,
    },
    ref: REF,
  });
}

function evolveWake(
  previousState: TopicClusteringProcessState,
  scheduledFor: number,
  now: number = scheduledFor,
) {
  return definition.evolve({
    previousState,
    input: { kind: "wake", scheduledFor, now },
    ref: REF,
  });
}

function bootstrappedState(): TopicClusteringProcessState {
  return { projectId: PROJECT_ID, enabled: true, currentRun: null };
}

/** Builder-authored intent keys are qualified per process instance. */
function runKey(runId: string, page: number): string {
  return `process:${encodeURIComponent(PROJECT_ID)}:run:${runId}:page-${page}`;
}

describe("nextDailySlot", () => {
  it("is deterministic and stable across days for one project", () => {
    const first = nextDailySlot({ projectId: PROJECT_ID, afterMs: 1_752_700_000_000 });
    const dayLater = nextDailySlot({ projectId: PROJECT_ID, afterMs: first });
    expect(dayLater - first).toBe(DAY_MS);
  });

  it("is strictly after the reference instant", () => {
    const afterMs = 1_752_700_000_000;
    expect(nextDailySlot({ projectId: PROJECT_ID, afterMs })).toBeGreaterThan(afterMs);
  });

  it("spreads a fleet of projects across the whole day, not a few spikes", () => {
    const base = 1_752_700_000_000;
    const ids = Array.from({ length: 2_000 }, (_, i) => `project-${i}`);
    const slots = new Set<number>();
    const hours = new Set<number>();
    for (const id of ids) {
      const offset = nextDailySlot({ projectId: id, afterMs: base }) % DAY_MS;
      slots.add(offset);
      hours.add(Math.floor(offset / (60 * 60 * 1000)));
    }

    // The previous assertion here was `slots.size > 1`, which cannot fail:
    // it passed while the whole fleet sat in 15 slots across hours 0/8/16,
    // because parseInt on a 64-hex-digit hash rounds to a multiple of 2^203.
    // Pin the property the ADR actually claims.
    expect(hours.size).toBe(24);
    expect(slots.size).toBeGreaterThan(1_000);
  });
});

describe("topicClustering process (runtime-built definition)", () => {
  describe("when a bootstrap request arrives", () => {
    it("enables the process and schedules the first wake without an intent", () => {
      const evolution = evolveEvent(
        initialState,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt: 10_000,
          data: { trigger: "bootstrap" },
        }),
      );

      expect(evolution.state.enabled).toBe(true);
      expect(evolution.state.projectId).toBe(PROJECT_ID);
      expect(evolution.intents).toEqual([]);
      expect(evolution.nextWakeAt).toBe(nextDailySlot({ projectId: PROJECT_ID, afterMs: 10_000 }));
    });

    it("is idempotent when re-sent by the backfill task", () => {
      const first = evolveEvent(
        initialState,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt: 10_000,
          data: { trigger: "bootstrap" },
        }),
      );
      const second = evolveEvent(
        first.state,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt: 11_000,
          data: { trigger: "bootstrap" },
        }),
      );

      expect(second.state).toEqual(first.state);
      expect(second.intents).toEqual([]);
    });
  });

  describe("when the daily wake fires with no run in flight", () => {
    it("emits one run intent identified by the start instant and reschedules", () => {
      const scheduledFor = Date.UTC(2026, 6, 17, 9, 30);
      const evolution = evolveWake(bootstrappedState(), scheduledFor);

      expect(evolution.intents).toHaveLength(1);
      expect(evolution.intents[0]).toEqual({
        messageKey: runKey("20260717T093000", 1),
        intentType: "run",
        payload: {
          runId: "20260717T093000",
          page: 1,
          searchAfter: null,
          window: { sinceMs: null, untilMs: scheduledFor - TOPIC_CLUSTERING_TRACE_SETTLE_MS },
        },
      });
      expect(evolution.state.currentRun).toEqual({
        runId: "20260717T093000",
        page: 1,
        updatedAtMs: scheduledFor,
        startedAtMs: scheduledFor,
        untilMs: scheduledFor - TOPIC_CLUSTERING_TRACE_SETTLE_MS,
      });
      expect(evolution.nextWakeAt).toBe(
        nextDailySlot({ projectId: PROJECT_ID, afterMs: scheduledFor }),
      );
    });
  });

  describe("when the daily wake fires during an active backlog walk", () => {
    it("skips the slot but keeps the schedule", () => {
      const scheduledFor = Date.UTC(2026, 6, 17, 9, 30);
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: {
          runId: "manual-1",
          page: 3,
          updatedAtMs: scheduledFor - 60_000,
        },
      };

      const evolution = evolveWake(state, scheduledFor);

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toEqual(state.currentRun);
      expect(evolution.nextWakeAt).toBe(
        nextDailySlot({ projectId: PROJECT_ID, afterMs: scheduledFor }),
      );
    });
  });

  describe("when the daily wake finds a stale abandoned run", () => {
    it("starts a fresh run", () => {
      const scheduledFor = Date.UTC(2026, 6, 17, 9, 30);
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: {
          runId: "20260716",
          page: 2,
          updatedAtMs: scheduledFor - TOPIC_CLUSTERING_STALE_RUN_MS - 1,
        },
      };

      const evolution = evolveWake(state, scheduledFor);

      expect(evolution.intents).toHaveLength(1);
      expect(evolution.state.currentRun?.runId).toBe("20260717T093000");
    });
  });

  describe("when wakes were missed for three days", () => {
    it("collapses the gap into exactly one catch-up run", () => {
      // The wake worker drains every due wake it finds; drive that loop.
      const missedSlot = Date.UTC(2026, 6, 14, 9, 30);
      const now = missedSlot + 3 * DAY_MS;

      let state = bootstrappedState();
      let nextWakeAt: number | null = missedSlot;
      const intents = [];
      let iterations = 0;

      while (nextWakeAt !== null && nextWakeAt <= now) {
        if (++iterations > 10) break; // guard against a runaway replay loop
        const evolution = evolveWake(state, nextWakeAt, now);
        state = evolution.state;
        nextWakeAt = evolution.nextWakeAt;
        intents.push(...evolution.intents);
      }

      expect(intents).toHaveLength(1);
      expect(intents[0]!.messageKey).toBe(runKey("20260717T093000", 1));
      expect(nextWakeAt).toBeGreaterThan(now);
    });
  });

  describe("when a catch-up run and the day's real slot fire on the same day", () => {
    it("mints distinct run identities so the second intent cannot dedup against the first", () => {
      // The fleet was down over midnight: yesterday's missed slot fires as a
      // catch-up at recovery, completes within minutes, and the day's real
      // slot still arrives hours later.
      const missedSlot = Date.UTC(2026, 6, 16, 15, 47);
      const recoveredAt = Date.UTC(2026, 6, 17, 9, 30);
      const catchUp = evolveWake(bootstrappedState(), missedSlot, recoveredAt);
      expect(catchUp.intents).toHaveLength(1);

      const catchUpRunId = catchUp.state.currentRun!.runId;
      const done = evolveEvent(
        catchUp.state,
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt: recoveredAt + 5 * 60_000,
          data: {
            runId: catchUpRunId,
            page: 1,
            mode: "incremental",
            tracesProcessed: 500,
            topicsCount: 8,
            subtopicsCount: 20,
          },
        }),
      );
      expect(done.state.currentRun).toBeNull();

      const slotWake = evolveWake(done.state, Date.UTC(2026, 6, 17, 15, 47));

      // A date-only run id made both wakes mint `run:20260717:page-1`; the
      // outbox's unique messageKey index then dropped the second insert
      // permanently, leaving currentRun set with no intent in flight — a
      // silent day-long wedge during which "Run now" also no-ops.
      expect(slotWake.intents).toHaveLength(1);
      expect(slotWake.state.currentRun?.runId).not.toBe(catchUpRunId);
      expect(slotWake.intents[0]!.messageKey).not.toBe(catchUp.intents[0]!.messageKey);
    });
  });

  describe("when a wake fires for a never-bootstrapped process", () => {
    it("decides nothing and clears its own wake", () => {
      const evolution = evolveWake(initialState, 5_000);

      expect(evolution.intents).toEqual([]);
      expect(evolution.nextWakeAt).toBeNull();
    });
  });

  describe("when a run ends as skipped for a suspended organization", () => {
    /** @scenario "A project whose organization nobody stands in clusters nothing" */
    it("frees the slot for a manual request an hour later and keeps the window open", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 10, 0);
      const untilMs = occurredAt - TOPIC_CLUSTERING_TRACE_SETTLE_MS;
      const skipped = evolveEvent(
        {
          ...bootstrappedState(),
          currentRun: { runId: "20260717", page: 1, updatedAtMs: occurredAt - 1, untilMs },
        },
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 1,
            mode: "incremental",
            tracesProcessed: 0,
            topicsCount: 0,
            subtopicsCount: 0,
            skippedReason: "organization_suspended",
          },
        }),
      );

      expect(skipped.state.currentRun).toBeNull();
      expect(skipped.state.clusteredThroughMs ?? null).toBeNull();

      const requestedAt = occurredAt + 60 * 60 * 1000;
      const asked = evolveEvent(
        skipped.state,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt: requestedAt,
          data: { trigger: "manual", requestedByUserId: "user-1" },
        }),
      );

      expect(asked.intents).toHaveLength(1);
      expect(asked.intents[0]).toMatchObject({ intentType: "run" });
    });
  });

  describe("when a manual request arrives while idle", () => {
    it("emits an immediate run intent without disturbing the daily slot", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 14, 0);
      const evolution = evolveEvent(
        bootstrappedState(),
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt,
          data: { trigger: "manual", requestedByUserId: "user-1" },
        }),
      );

      expect(evolution.intents).toEqual([
        {
          messageKey: runKey(`manual-${occurredAt}`, 1),
          intentType: "run",
          payload: {
            runId: `manual-${occurredAt}`,
            page: 1,
            searchAfter: null,
            window: { sinceMs: null, untilMs: occurredAt - TOPIC_CLUSTERING_TRACE_SETTLE_MS },
          },
        },
      ]);
      expect(evolution.nextWakeAt).toBe(
        nextDailySlot({ projectId: PROJECT_ID, afterMs: occurredAt }),
      );
    });
  });

  describe("when a manual request arrives during an active run", () => {
    it("does not pile a second run onto the project", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 14, 0);
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: { runId: "20260717", page: 1, updatedAtMs: occurredAt - 1 },
      };

      const evolution = evolveEvent(
        state,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt,
          data: { trigger: "manual" },
        }),
      );

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toEqual(state.currentRun);
    });
  });

  describe("when a page completes with a continuation cursor", () => {
    it("emits the next page intent carrying the cursor", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 10, 0);
      const evolution = evolveEvent(
        {
          ...bootstrappedState(),
          currentRun: {
            runId: "20260717",
            page: 1,
            updatedAtMs: occurredAt - 1,
          },
        },
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 1,
            mode: "batch",
            tracesProcessed: 2_000,
            topicsCount: 8,
            subtopicsCount: 20,
            nextSearchAfter: [occurredAt - 5_000, "trace-x"],
          },
        }),
      );

      expect(evolution.intents).toEqual([
        {
          messageKey: runKey("20260717", 2),
          intentType: "run",
          payload: {
            runId: "20260717",
            page: 2,
            searchAfter: [occurredAt - 5_000, "trace-x"],
            topicsRecorded: true,
            recordedSinceMs: occurredAt - 1,
          },
        },
      ]);
      expect(evolution.state.currentRun?.page).toBe(2);
    });

    /** @scenario "A rebuild replaces the project's topics on the first page that records any" */
    it.each([
      ["records no topics and none came before", 0, undefined, false],
      ["records topics", 8, undefined, true],
      ["records none after an earlier page did", 0, true, true],
    ] as const)("tells the next page whether a page %s", (_name, topicsCount, before, expected) => {
      const occurredAt = Date.UTC(2026, 6, 17, 10, 0);
      const evolution = evolveEvent(
        {
          ...bootstrappedState(),
          currentRun: {
            runId: "20260717",
            page: 2,
            updatedAtMs: occurredAt - 1,
            ...(before === undefined ? {} : { topicsRecorded: before }),
          },
        },
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 2,
            mode: "batch",
            tracesProcessed: 2_000,
            topicsCount,
            subtopicsCount: 0,
            nextSearchAfter: [occurredAt - 5_000, "trace-x"],
          },
        }),
      );

      expect(evolution.intents[0]?.payload).toMatchObject({ page: 3, topicsRecorded: expected });
      expect(evolution.state.currentRun?.topicsRecorded).toBe(expected);
    });
  });

  describe("when the final page completes", () => {
    it("clears the in-flight run", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 10, 0);
      const evolution = evolveEvent(
        {
          ...bootstrappedState(),
          currentRun: {
            runId: "20260717",
            page: 2,
            updatedAtMs: occurredAt - 1,
          },
        },
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 2,
            mode: "batch",
            tracesProcessed: 300,
            topicsCount: 8,
            subtopicsCount: 20,
          },
        }),
      );

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toBeNull();
    });
  });

  describe("when a superseded run's completion arrives late", () => {
    it("ignores it instead of resurrecting the old run over the live one", () => {
      const occurredAt = Date.UTC(2026, 6, 18, 10, 0);
      const liveRun = {
        runId: "20260718",
        page: 1,
        updatedAtMs: occurredAt - 60_000,
      };

      const evolution = evolveEvent(
        { ...bootstrappedState(), currentRun: liveRun },
        makeEvent({
          type: "lw.obs.topic_clustering.run_completed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 4,
            mode: "batch",
            tracesProcessed: 2_000,
            topicsCount: 8,
            subtopicsCount: 20,
            nextSearchAfter: [occurredAt - 5_000, "trace-old"],
          },
        }),
      );

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toEqual(liveRun);
    });
  });

  describe("when a superseded run's failure arrives late", () => {
    it("leaves the live run in flight so the next wake does not start a third", () => {
      const occurredAt = Date.UTC(2026, 6, 18, 10, 0);
      const liveRun = {
        runId: "20260718",
        page: 2,
        updatedAtMs: occurredAt - 60_000,
      };

      const evolution = evolveEvent(
        { ...bootstrappedState(), currentRun: liveRun },
        makeEvent({
          type: "lw.obs.topic_clustering.run_failed",
          occurredAt,
          data: {
            runId: "20260717",
            page: 4,
            error: "langevals unavailable",
          },
        }),
      );

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toEqual(liveRun);
    });
  });

  describe("when a run fails after retries", () => {
    it("clears the in-flight run so the next wake can start fresh", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 10, 0);
      const evolution = evolveEvent(
        {
          ...bootstrappedState(),
          currentRun: {
            runId: "20260717",
            page: 2,
            updatedAtMs: occurredAt - 1,
          },
        },
        makeEvent({
          type: "lw.obs.topic_clustering.run_failed",
          occurredAt,
          data: { runId: "20260717", page: 2, error: "langevals unavailable" },
        }),
      );

      expect(evolution.intents).toEqual([]);
      expect(evolution.state.currentRun).toBeNull();
      expect(evolution.nextWakeAt).toBe(
        nextDailySlot({ projectId: PROJECT_ID, afterMs: occurredAt }),
      );
    });
  });

  describe("when an event is handled long after it occurred", () => {
    it("schedules the next slot ahead of the present, not behind it", () => {
      const occurredAt = Date.UTC(2026, 6, 17, 2, 0);
      // A backed-up subscriber delivers the event a full day late.
      const now = occurredAt + DAY_MS;

      const evolution = evolveEvent(
        bootstrappedState(),
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt,
          data: { trigger: "bootstrap" },
        }),
        now,
      );

      // Scheduling from business time put nextWakeAt in the PAST, which fired
      // an immediate wake whose run intent collided with an already-dispatched
      // messageKey and was dropped, losing a day's clustering with no signal.
      expect(evolution.nextWakeAt).toBe(nextDailySlot({ projectId: PROJECT_ID, afterMs: now }));
      expect(evolution.nextWakeAt!).toBeGreaterThan(now);
    });
  });

  describe("when a backlog walk stalls hours after starting", () => {
    it("is reclaimed by the next daily wake rather than deferring it a second day", () => {
      const startedAtMs = Date.UTC(2026, 6, 17, 2, 0);
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: {
          runId: "20260717",
          page: 51,
          // Pages flowed for five hours, then the walk died silently.
          updatedAtMs: startedAtMs + 5 * 60 * 60 * 1000,
          startedAtMs,
        },
      };

      const evolution = evolveWake(state, startedAtMs + DAY_MS);

      // Measuring staleness from the last page made this run look fresh at the
      // next slot (19h < 20h), skipping it and wedging the project for 48h.
      expect(evolution.state.currentRun?.runId).toBe("20260718T020000");
      expect(evolution.intents).toHaveLength(1);
    });

    it("keeps deferring while the walk is genuinely young", () => {
      const startedAtMs = Date.UTC(2026, 6, 17, 2, 0);
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: {
          runId: "20260717",
          page: 4,
          updatedAtMs: startedAtMs,
          startedAtMs,
        },
      };

      const evolution = evolveWake(state, startedAtMs + 60_000);

      expect(evolution.state.currentRun).toEqual(state.currentRun);
      expect(evolution.intents).toEqual([]);
    });
  });

  describe("when a manual request arrives while a stale run is still recorded", () => {
    it("starts a run instead of silently deferring to a dead one", () => {
      const startedAtMs = 1_000_000;
      const occurredAt = startedAtMs + TOPIC_CLUSTERING_STALE_RUN_MS + 1;
      const state: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: {
          runId: "20260717",
          page: 3,
          updatedAtMs: startedAtMs,
          startedAtMs,
        },
      };

      const evolution = evolveEvent(
        state,
        makeEvent({
          type: "lw.obs.topic_clustering.requested",
          occurredAt,
          data: { trigger: "manual" },
        }),
      );

      // Deferring here made "Run now" a no-op for as long as the wedge lasted,
      // while the route still reported success back to the user.
      expect(evolution.intents).toHaveLength(1);
      expect(evolution.state.currentRun?.runId).toBe(`manual-${occurredAt}`);
    });

    it("mints the same run id when the request is redelivered late", () => {
      const occurredAt = 5_000_000;
      const event = makeEvent({
        type: "lw.obs.topic_clustering.requested",
        occurredAt,
        data: { trigger: "manual" },
      });

      const prompt = evolveEvent(bootstrappedState(), event, occurredAt);
      const late = evolveEvent(bootstrappedState(), event, occurredAt + DAY_MS);

      // Run identity must come from business time, or a redelivery would mint
      // a second run alongside the first.
      expect(late.state.currentRun?.runId).toBe(prompt.state.currentRun?.runId);
    });
  });

  describe("given a project that keeps a clustering watermark", () => {
    const startedAtMs = Date.UTC(2026, 10, 1, 9, 30);
    const untilMs = startedAtMs - TOPIC_CLUSTERING_TRACE_SETTLE_MS;
    const walking = (page: number): TopicClusteringProcessState => ({
      ...bootstrappedState(),
      clusteredThroughMs: untilMs - DAY_MS,
      currentRun: { runId: "run-1", page, updatedAtMs: startedAtMs, startedAtMs, untilMs },
    });
    const completed = (data: Record<string, unknown>) =>
      makeEvent({
        type: "lw.obs.topic_clustering.run_completed",
        occurredAt: startedAtMs + 60_000,
        data: {
          runId: "run-1",
          page: 2,
          mode: "incremental",
          tracesProcessed: 40,
          topicsCount: 0,
          subtopicsCount: 0,
          ...data,
        },
      });

    /** @scenario "A finished run moves the clustering watermark so the next run skips what it read" */
    it("moves the watermark to the finished run's window end and starts the next run from it", () => {
      const finished = evolveEvent(walking(2), completed({}));
      expect(finished.state.clusteredThroughMs).toBe(untilMs);
      expect(finished.state.currentRun).toBeNull();

      const nextSlot = startedAtMs + DAY_MS;
      const next = evolveWake(finished.state, nextSlot);
      expect(next.intents[0]?.payload).toEqual({
        runId: expect.any(String),
        page: 1,
        searchAfter: null,
        window: { sinceMs: untilMs, untilMs: nextSlot - TOPIC_CLUSTERING_TRACE_SETTLE_MS },
      });
    });

    /** @scenario "A finished run moves the clustering watermark so the next run skips what it read" */
    it("carries the run's window onto every continuation page", () => {
      const evolution = evolveEvent(
        walking(1),
        completed({ page: 1, nextSearchAfter: [untilMs - 5_000, "trace-x"] }),
      );
      expect(evolution.intents[0]?.payload).toEqual({
        runId: "run-1",
        page: 2,
        searchAfter: [untilMs - 5_000, "trace-x"],
        topicsRecorded: false,
        window: { sinceMs: untilMs - DAY_MS, untilMs },
      });
      expect(evolution.state.clusteredThroughMs).toBe(untilMs - DAY_MS);
    });

    /** @scenario "An incremental run's later page waits for the topics its earlier page created" */
    it.each([
      ["records topics", { topicsCount: 2 }, undefined, startedAtMs],
      ["records only subtopics", { subtopicsCount: 3 }, undefined, startedAtMs],
      ["records nothing after an earlier page did", {}, startedAtMs - 5_000, startedAtMs - 5_000],
      ["records nothing and none before did", {}, undefined, undefined],
    ] as const)(
      "tells the next page when the recording page was requested, when a page %s",
      (_name, counts, before, expected) => {
        const state = walking(2);
        const evolution = evolveEvent(
          {
            ...state,
            currentRun: {
              ...state.currentRun!,
              ...(before === undefined ? {} : { recordedSinceMs: before }),
            },
          },
          completed({ ...counts, nextSearchAfter: [untilMs - 5_000, "trace-x"] }),
        );

        const payload = evolution.intents[0]?.payload as { recordedSinceMs?: number } | undefined;
        expect(payload?.recordedSinceMs).toBe(expected);
        expect(evolution.state.currentRun?.recordedSinceMs).toBe(expected);
      },
    );

    /** @scenario "A run that clustered nothing leaves the watermark where it was" */
    it.each(["not_configured", "recently_clustered"])(
      "keeps the watermark when the walk ended %s",
      (skippedReason) => {
        const evolution = evolveEvent(walking(2), completed({ skippedReason }));
        expect(evolution.state.clusteredThroughMs).toBe(untilMs - DAY_MS);
      },
    );

    /** @scenario "A run that clustered nothing leaves the watermark where it was" */
    it("keeps the watermark when the run fails", () => {
      const evolution = evolveEvent(
        walking(2),
        makeEvent({
          type: "lw.obs.topic_clustering.run_failed",
          occurredAt: startedAtMs + 60_000,
          data: {
            runId: "run-1",
            page: 2,
            error: "boom",
            errorCode: "clustering_service",
            isUserActionable: false,
          },
        }),
      );
      expect(evolution.state.clusteredThroughMs).toBe(untilMs - DAY_MS);
      expect(evolution.state.currentRun).toBeNull();
    });

    /** @scenario "A run that clustered nothing leaves the watermark where it was" */
    it("keeps the watermark when a run recorded before windows existed finishes", () => {
      const legacy: TopicClusteringProcessState = {
        ...bootstrappedState(),
        currentRun: { runId: "run-1", page: 2, updatedAtMs: startedAtMs },
      };
      const evolution = evolveEvent(legacy, completed({}));
      expect(evolution.state.clusteredThroughMs ?? null).toBeNull();
    });
  });
});
