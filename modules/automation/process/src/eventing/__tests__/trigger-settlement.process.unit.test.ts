import { TriggerAction, TRIGGER_MATCH_RECORDED_EVENT_TYPE } from "@langwatch/automation-contract";
import type { TriggerMatchRecordedEventData } from "@langwatch/automation-contract";
import { buildIntentAccessor } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { automationProcessDefinition } from "../../__tests__/fixtures/pipeline-test-harness.ts";
import {
  MAX_PENDING_MATCHES,
  PERSIST_PAGE_MAX,
  type SettlementState,
  triggerSettlementStateSchema,
} from "../../rules/trigger-settlement-state.rules.ts";
import {
  addPending,
  digestBatchKey,
  drainDue,
  pagePersistMatches,
  settleDueAtOf,
} from "../../rules/trigger-settlement.rules.ts";
import { recordTriggerMatchDedupeId } from "../automation.pipeline.ts";

const initialState = (): SettlementState => ({
  pendingMatches: {},
  overflowFlushed: 0,
});

const match = (
  overrides: Partial<TriggerMatchRecordedEventData> = {},
): TriggerMatchRecordedEventData => ({
  triggerId: "trigger-1",
  traceId: "trace-1",
  action: TriggerAction.SEND_EMAIL,
  actionClass: "notify",
  traceDebounceMs: 30_000,
  notificationCadence: "immediate",
  ...overrides,
});

describe("trigger settlement process", () => {
  describe("given a trace is already pending", () => {
    describe("when the trace matches again", () => {
      it("moves the durable settle wake later", () => {
        const first = addPending(initialState(), match(), 1_000);
        const second = addPending(first.state, match(), 10_000);

        expect(second.nextBoundary).toBe(40_000);
      });
    });
  });

  describe("given a passing result opens a settle window and a failing one ends it", () => {
    /** @scenario A failing result at the end of a settle window still sends its alert */
    it("settles the match after the failing result is stored", () => {
      const passingAt = 60_200;
      const failingAt = 89_900;
      const storedAt = failingAt + 2_000;
      const staged = new Map<string, number>();
      for (const occurredAt of [passingAt, failingAt]) {
        const id = recordTriggerMatchDedupeId({ ...match(), tenantId: "project-1", occurredAt });
        if (!staged.has(id)) staged.set(id, occurredAt);
      }
      // The failing result's match repeats the passing one's, so only the first is recorded.
      expect([...staged.values()]).toEqual([passingAt]);

      const { state, nextBoundary } = addPending(initialState(), match(), passingAt);

      expect(nextBoundary).toBeGreaterThan(storedAt);
      expect(drainDue(state, storedAt).boundaries).toEqual([]);
      expect(drainDue(state, nextBoundary ?? 0).boundaries).toEqual([
        { key: nextBoundary, traceIds: ["trace-1"] },
      ]);
    });

    it("adds no wait to a match late in its window, or to one that waits for nothing", () => {
      expect(settleDueAtOf({ matchedAt: 75_000, traceDebounceMs: 30_000 })).toBe(105_000);
      expect(settleDueAtOf({ matchedAt: 75_000, traceDebounceMs: 0 })).toBe(75_000);
    });
  });

  describe("given notify and persist matches are due", () => {
    describe("when the process wakes", () => {
      it("coalesces notify matches at one cadence boundary", () => {
        const state: SettlementState = {
          pendingMatches: {
            "trace-b": {
              settleDueAt: 900,
              dispatchDueAt: 1_000,
              actionClass: "notify",
              settleWindowBucket: "30000-0",
            },
            "trace-a": {
              settleDueAt: 800,
              dispatchDueAt: 1_000,
              actionClass: "notify",
              settleWindowBucket: "30000-0",
            },
          },
          overflowFlushed: 0,
        };

        expect(drainDue(state, 1_000).boundaries).toEqual([
          { key: 1_000, traceIds: ["trace-a", "trace-b"] },
        ]);
      });

      /** @scenario "Settled persist matches dispatch in bounded pages" */
      it("pages the settled persist matches deterministically", () => {
        const state: SettlementState = {
          pendingMatches: {
            "trace-a": {
              settleDueAt: 800,
              dispatchDueAt: 1_000,
              actionClass: "persist",
              settleWindowBucket: "30000-0",
            },
            "trace-b": {
              settleDueAt: 900,
              dispatchDueAt: 1_000,
              actionClass: "persist",
              settleWindowBucket: "30000-0",
            },
          },
          overflowFlushed: 0,
        };

        expect(drainDue(state, 1_000).persistPages).toEqual([
          {
            traceIds: ["trace-a", "trace-b"],
            pageKey: digestBatchKey(["trace-a@30000-0", "trace-b@30000-0"]),
          },
        ]);
        // Identical state drains to byte-identical keys: what a revision
        // conflict re-runs and an event redelivery replay must produce.
        expect(drainDue(state, 1_000).persistPages).toEqual(drainDue(state, 1_000).persistPages);
      });

      it("splits more settled matches than the page bound into multiple pages", () => {
        const matches = Array.from({ length: PERSIST_PAGE_MAX + 3 }, (_, index) => ({
          traceId: `trace-${String(index).padStart(3, "0")}`,
          settleWindowBucket: "30000-0",
        }));

        const pages = pagePersistMatches({ matches });

        expect(pages).toHaveLength(2);
        expect(pages[0]!.traceIds).toHaveLength(PERSIST_PAGE_MAX);
        expect(pages[1]!.traceIds).toHaveLength(3);
        expect(pages[0]!.pageKey).not.toBe(pages[1]!.pageKey);
        // Insertion order does not leak into the keys.
        expect(pagePersistMatches({ matches: [...matches].reverse() })).toEqual(pages);
      });

      it("keeps the next future boundary durable", () => {
        const state: SettlementState = {
          pendingMatches: {
            due: {
              settleDueAt: 800,
              dispatchDueAt: 1_000,
              actionClass: "notify",
              settleWindowBucket: "30000-0",
            },
            future: {
              settleDueAt: 1_800,
              dispatchDueAt: 2_000,
              actionClass: "notify",
              settleWindowBucket: "30000-0",
            },
          },
          overflowFlushed: 0,
        };

        expect(drainDue(state, 1_000).nextBoundary).toBe(2_000);
      });
    });
  });

  describe("given matches pending at several dispatch boundaries", () => {
    const pending = (
      dispatchDueAt: number,
      actionClass: "notify" | "persist",
    ): SettlementState["pendingMatches"][string] => ({
      settleDueAt: dispatchDueAt,
      dispatchDueAt,
      actionClass,
      settleWindowBucket: "30000-0",
    });
    const persistTraceIds = Array.from(
      { length: 2 * PERSIST_PAGE_MAX + 10 },
      (_, index) => `persist-${String(index).padStart(3, "0")}`,
    );
    const state: SettlementState = {
      pendingMatches: {
        "notify-b": pending(1_000, "notify"),
        "notify-a": pending(1_000, "notify"),
        "notify-c": pending(2_000, "notify"),
        "notify-d": pending(3_000, "notify"),
        ...Object.fromEntries(
          persistTraceIds.map((traceId, index) => [
            traceId,
            pending(index % 2 === 0 ? 1_500 : 2_500, "persist"),
          ]),
        ),
        "notify-future": pending(10_000, "notify"),
      },
      overflowFlushed: 0,
    };
    const definition = automationProcessDefinition({ name: "triggerSettlement" });
    const wakeAt = (now: number) =>
      definition.config.onWake!(state, {
        at: 1_000,
        now,
        key: "trigger-1",
        projectId: "project-1",
        intent: buildIntentAccessor(definition.config.intents),
      });

    describe("when the wake armed for the first boundary is handled after all of them", () => {
      /** @scenario "A late wake drains every overdue match in one commit" */
      it("dispatches every overdue match in one evolution, persist matches in bounded pages", () => {
        const evolution = wakeAt(5_000);

        const pages = pagePersistMatches({
          matches: persistTraceIds.map((traceId) => ({ traceId, settleWindowBucket: "30000-0" })),
        });

        expect(pages.map((page) => page.traceIds.length)).toEqual([
          PERSIST_PAGE_MAX,
          PERSIST_PAGE_MAX,
          10,
        ]);
        expect(evolution.intents?.map((intent) => intent.messageKey)).toEqual([
          `digest:1000:${digestBatchKey(["notify-a", "notify-b"])}`,
          `digest:2000:${digestBatchKey(["notify-c"])}`,
          `digest:3000:${digestBatchKey(["notify-d"])}`,
          ...pages.map((page) => `persist:${page.pageKey}`),
        ]);
        expect(
          evolution.intents
            ?.filter((intent) => intent.intentType === "persistMatch")
            .map((intent) => intent.payload),
        ).toEqual(pages.map((page) => ({ triggerId: "trigger-1", traceIds: page.traceIds })));
      });

      /** @scenario "A late wake drains every overdue match in one commit" */
      it("keeps only the future match pending and arms the next wake at its boundary", () => {
        const evolution = wakeAt(5_000);

        const { pendingMatches } = triggerSettlementStateSchema.parse(evolution.state);
        expect(Object.keys(pendingMatches)).toEqual(["notify-future"]);
        expect(evolution.nextWakeAt).toBe(10_000);
      });

      /** @scenario "A late wake drains every overdue match in one commit" */
      it("mints the same messages whichever later instant handles it", () => {
        expect(wakeAt(9_999)).toEqual(wakeAt(5_000));
      });
    });

    describe("when the wake is handled on time", () => {
      it("drains only the boundary it was armed for", () => {
        const evolution = wakeAt(1_000);

        expect(evolution.intents?.map((intent) => intent.messageKey)).toEqual([
          `digest:1000:${digestBatchKey(["notify-a", "notify-b"])}`,
        ]);
        expect(evolution.nextWakeAt).toBe(1_500);
      });
    });
  });

  describe("given a persist match completed its settle round", () => {
    describe("when later activity arrives in a new settle window", () => {
      /** @scenario "A later settlement round is never swallowed by a completed page" */
      it("creates a fresh persist intent for the later round", () => {
        const definition = automationProcessDefinition({
          name: "triggerSettlement",
        });
        const evolve = definition.config.handlers[TRIGGER_MATCH_RECORDED_EVENT_TYPE]!;
        const intent = buildIntentAccessor(definition.config.intents);
        const context = {
          key: "trigger-1",
          projectId: "project-1",
          intent,
        };

        const firstRound = evolve(
          initialState(),
          match({
            action: TriggerAction.ADD_TO_DATASET,
            actionClass: "persist",
          }),
          { ...context, at: 1_000, now: 1_000 },
        );
        const firstWake = definition.config.onWake!(firstRound.state, {
          ...context,
          at: 35_000,
          now: 35_000,
        });
        const secondRound = evolve(
          firstWake.state,
          match({
            action: TriggerAction.ADD_TO_DATASET,
            actionClass: "persist",
          }),
          { ...context, at: 35_001, now: 35_001 },
        );
        const secondWake = definition.config.onWake!(secondRound.state, {
          ...context,
          at: 65_001,
          now: 65_001,
        });

        // The settle-window bucket is inside the page hash, so the second
        // round's page cannot collide with the completed first round's
        // outbox row and be swallowed by the dedup.
        expect(firstWake.intents?.map((intent) => intent.messageKey)).toEqual([
          `persist:${digestBatchKey(["trace-1@30000-0"])}`,
        ]);
        expect(secondWake.intents?.map((intent) => intent.messageKey)).toEqual([
          `persist:${digestBatchKey(["trace-1@30000-1"])}`,
        ]);
      });
    });
  });

  describe("given two automations persist the same trace in one settle window", () => {
    describe("when both settle rounds dispatch", () => {
      /** @scenario "Two automations that match the same trace keep separate pages" */
      it("keys each automation's page separately in the outbox", () => {
        const definition = automationProcessDefinition({
          name: "triggerSettlement",
        });
        const evolve = definition.config.handlers[TRIGGER_MATCH_RECORDED_EVENT_TYPE]!;
        // The runtime builds the intent factories with the process key, and
        // that prefix is what separates two automations whose page bodies are
        // byte-identical.
        const pageKeysOf = ({ triggerId }: { triggerId: string }) => {
          const context = {
            key: triggerId,
            projectId: "project-1",
            intent: buildIntentAccessor(definition.config.intents, {
              processKey: triggerId,
            }),
          };
          const round = evolve(
            initialState(),
            match({
              triggerId,
              action: TriggerAction.ADD_TO_DATASET,
              actionClass: "persist",
            }),
            { ...context, at: 1_000, now: 1_000 },
          );
          return definition.config.onWake!(round.state, {
            ...context,
            at: 35_000,
            now: 35_000,
          }).intents?.map((intent) => intent.messageKey);
        };

        const pageBody = `persist:${digestBatchKey(["trace-1@30000-0"])}`;

        expect(pageKeysOf({ triggerId: "trigger-1" })).toEqual([`process:trigger-1:${pageBody}`]);
        expect(pageKeysOf({ triggerId: "trigger-2" })).toEqual([`process:trigger-2:${pageBody}`]);
      });
    });
  });

  describe("given more pending matches than the state bound", () => {
    describe("when another match is recorded", () => {
      it("flushes the oldest match out of pending state without discarding it", () => {
        const pendingMatches = Object.fromEntries(
          Array.from({ length: MAX_PENDING_MATCHES }, (_, index) => [
            `trace-${index}`,
            {
              settleDueAt: index,
              dispatchDueAt: index,
              actionClass: "notify" as const,
              settleWindowBucket: "30000-0",
            },
          ]),
        );

        const next = addPending(
          { pendingMatches, overflowFlushed: 0 },
          match({ traceId: "newest" }),
          MAX_PENDING_MATCHES + 1,
        );

        expect(Object.keys(next.state.pendingMatches)).toHaveLength(MAX_PENDING_MATCHES);
        expect(next.state.pendingMatches["trace-0"]).toBeUndefined();
        expect(next.state.overflowFlushed).toBe(1);
        expect(next.flushed).toEqual([
          {
            traceId: "trace-0",
            match: {
              settleDueAt: 0,
              dispatchDueAt: 0,
              actionClass: "notify",
              settleWindowBucket: "30000-0",
            },
          },
        ]);
      });

      /** @scenario "Pending matches are bounded without losing matches" */
      it("emits immediate dispatch intents for the flushed matches plus one log intent", () => {
        const pendingMatches = Object.fromEntries(
          Array.from({ length: MAX_PENDING_MATCHES }, (_, index) => [
            `trace-${index}`,
            {
              settleDueAt: index,
              dispatchDueAt: index === 0 ? 1_000 : index,
              actionClass: index === 0 ? ("persist" as const) : ("notify" as const),
              settleWindowBucket: "30000-0",
            },
          ]),
        );
        const definition = automationProcessDefinition({
          name: "triggerSettlement",
        });
        const evolve = definition.config.handlers[TRIGGER_MATCH_RECORDED_EVENT_TYPE]!;

        const evolution = evolve(
          { pendingMatches, overflowFlushed: 4 },
          match({ traceId: "newest" }),
          {
            at: MAX_PENDING_MATCHES + 1,
            now: MAX_PENDING_MATCHES + 1,
            key: "trigger-1",
            projectId: "project-1",
            intent: buildIntentAccessor(definition.config.intents),
          },
        );

        // trace-0 (oldest, persist-class) flushes to an immediate persist
        // intent with its settle-window identity; the log intent records the
        // running flush count. Nothing is discarded.
        expect(evolution.intents).toEqual([
          {
            messageKey: `persist:${digestBatchKey(["trace-0@30000-0"])}`,
            intentType: "persistMatch",
            payload: {
              triggerId: "trigger-1",
              traceIds: ["trace-0"],
            },
          },
          {
            messageKey: "overflow:trigger-1:0",
            intentType: "logOverflow",
            payload: {
              triggerId: "trigger-1",
              flushed: 1,
              totalFlushed: 5,
            },
          },
        ]);
      });

      // Keyed on trigger + event minute to coalesce storms to one row per
      // minute, deduplicated on redelivery.
      it("keys the overflow entry per trigger per minute so a storm coalesces", () => {
        const definition = automationProcessDefinition({
          name: "triggerSettlement",
        });
        const evolve = definition.config.handlers[TRIGGER_MATCH_RECORDED_EVENT_TYPE]!;
        // The oldest entry is the one that flushes; persist-class keeps this
        // fixture about the overflow key rather than digest batching.
        const pendingEntry = (offset: number, index: number) =>
          [
            `trace-${offset}-${index}`,
            {
              settleDueAt: index,
              dispatchDueAt: index === 0 ? 1_000 : index,
              actionClass: index === 0 ? ("persist" as const) : ("notify" as const),
              settleWindowBucket: "30000-0",
            },
          ] as const;
        const fullPending = (offset: number) =>
          Object.fromEntries(
            Array.from({ length: MAX_PENDING_MATCHES }, (_, index) => pendingEntry(offset, index)),
          );
        const overflowKeyAt = (at: number, triggerId: string) =>
          evolve(
            { pendingMatches: fullPending(at), overflowFlushed: 0 },
            match({ traceId: `newest-${at}` }),
            {
              at,
              now: at,
              key: triggerId,
              projectId: "project-1",
              intent: buildIntentAccessor(definition.config.intents),
            },
          ).intents?.find((intent) => intent.intentType === "logOverflow")?.messageKey;

        const minuteStart = 3 * 60_000;
        expect(overflowKeyAt(minuteStart, "trigger-1")).toBe("overflow:trigger-1:3");
        // Anywhere else inside the same minute collapses onto that same row.
        expect(overflowKeyAt(minuteStart + 59_999, "trigger-1")).toBe("overflow:trigger-1:3");
        // The next minute gets its own row, so the storm stays visible.
        expect(overflowKeyAt(minuteStart + 60_000, "trigger-1")).toBe("overflow:trigger-1:4");
        // A different trigger in the same minute is never coalesced into
        // another trigger's row — the outbox uniqueness carries no processKey,
        // so the trigger has to be in the key itself.
        expect(overflowKeyAt(minuteStart, "trigger-2")).toBe("overflow:trigger-2:3");
      });
    });
  });

  describe("given a match recorded with the micro-batch mark", () => {
    describe("when its settle window drains", () => {
      /** @scenario "The mark travels from the recorded match to dispatch" */
      it("carries the trace among the confirmed traces of its boundary and its persist page", () => {
        const marked = addPending(
          initialState(),
          match({ traceId: "trace-a", confirmedBy: "microbatch" }),
          1_000,
        );
        const both = addPending(marked.state, match({ traceId: "trace-b" }), 1_000);
        const notify = drainDue(both.state, 1_000_000);
        expect(notify.boundaries).toEqual([
          {
            key: expect.any(Number),
            traceIds: ["trace-a", "trace-b"],
            confirmedTraceIds: ["trace-a"],
          },
        ]);

        const persisted = addPending(
          initialState(),
          match({ traceId: "trace-c", actionClass: "persist", confirmedBy: "microbatch" }),
          1_000,
        );
        const [page] = drainDue(persisted.state, 1_000_000).persistPages;
        expect(page?.confirmedTraceIds).toEqual(["trace-c"]);
      });

      /** @scenario "A match checked against an earlier query is not confirmed by it" */
      it("carries the checked query of each trace to its boundary", () => {
        const first = addPending(
          initialState(),
          match({ traceId: "trace-a", confirmedBy: "microbatch", checkedQuery: "q1" }),
          1_000,
        );
        const again = addPending(first.state, match({ traceId: "trace-a" }), 1_000);
        const [boundary] = drainDue(again.state, 1_000_000).boundaries;
        expect(boundary).toMatchObject({
          confirmedTraceIds: ["trace-a"],
          checkedQueries: { "trace-a": "q1" },
        });
      });
    });
  });
});
