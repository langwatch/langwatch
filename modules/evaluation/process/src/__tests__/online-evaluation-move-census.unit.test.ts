/**
 * @vitest-environment node
 * The fleet's stored preconditions, checked after the moved statements match, judge what they
 * judged on the path the monitor left, at trace and conversation level. ADR-274.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  classifyMonitorMove,
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  queryRunsAsPreconditions,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { EvaluationPreconditionService } from "../features/execution/services/evaluation-precondition.service.ts";
import { isEvaluationSampled } from "../rules/evaluation-sampling.rules.ts";
import { buildExecuteCommand, buildMonitor } from "./support/evaluation-execution.fixtures.ts";
import { matchHarness, prepare } from "./support/evaluation-query-match.fixtures.ts";
import {
  CENSUS_PRECONDITIONS,
  CENSUS_RUNS,
  CENSUS_TRACES,
} from "./support/online-evaluation-move-census.fixtures.ts";

const preconditions = EvaluationPreconditionService.create();

const ownMappings = {
  mapping: { question: { source: "input" }, answer: { source: "output" } },
  expansions: [],
};

/** One command prepared for a monitor; the run it hands the judge and its events, ids dropped. */
async function prepareCommand(input: {
  monitor: ReturnType<typeof buildMonitor>;
  editorFlag: boolean;
  data: Partial<ExecuteEvaluationCommandData>;
}) {
  const harness = matchHarness({ flag: input.editorFlag, withMicrobatch: true });
  const { deps, events } = await prepare({
    monitor: input.monitor,
    harness,
    attempt: 1,
    overrides: input.data,
  });
  const [run] = deps.evaluations.executeForTrace.mock.calls.map(([call]) => call);
  return {
    run: run ?? null,
    events: events.map(({ id: _id, createdAt: _createdAt, ...event }) => event),
    queued: await harness.queue.takeDue({
      projectId: "project-evaluation-test",
      monitorId: "monitor-test",
      now: Number.MAX_SAFE_INTEGER,
      limit: 10,
    }),
  };
}

/** The move's decision for a monitor row, as the upgrade step reads it. */
function movedColumnsOf(row: Parameters<typeof classifyMonitorMove>[0]) {
  const decision = classifyMonitorMove(row);
  if (decision.outcome !== "mapped") throw new Error(`expected a move, got ${decision.reason}`);
  const level = decision.endRule ? "conversation" : "trace";
  const matchPlan = deriveMonitorMatchPlan({
    level,
    conditions: [],
    selections: [],
    endRule: decision.endRule,
    endConditions: [],
  });
  return { query: decision.statement, endRule: decision.endRule, matchPlan, notes: decision.notes };
}

describe("a trace-level monitor the move gives the every-trace query, its preconditions kept", () => {
  const traceMonitor = (input: { preconditions: unknown; sample: number; moved: boolean }) => {
    const row = {
      level: "trace",
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      checkType: "custom/test",
      sample: input.sample,
    };
    const moved = input.moved ? movedColumnsOf(row) : null;
    return buildMonitor({
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      sample: input.sample,
      mappings: ownMappings,
      ...(moved
        ? { query: moved.query, matchPlan: moved.matchPlan, preconditionsAfterQuery: true }
        : {}),
    });
  };

  describe.each([true, false])("given release_online_evaluations_editor is %s", (editorFlag) => {
    describe.each([1, 0.5])("given a sample of %s", (sample) => {
      /** @scenario "A trace-level monitor moved with its preconditions decides as before" */
      it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
        "decides every census trace as the preconditions did (set $index)",
        async ({ rules }) => {
          let ready = 0;
          for (const { traceId, fields } of CENSUS_RUNS) {
            const data = { traceId, ...fields };
            const before = await prepareCommand({
              monitor: traceMonitor({ preconditions: rules, sample, moved: false }),
              editorFlag,
              data,
            });
            const after = await prepareCommand({
              monitor: traceMonitor({ preconditions: rules, sample, moved: true }),
              editorFlag,
              data,
            });
            expect({ traceId, run: after.run, events: after.events }).toEqual({
              traceId,
              run: before.run,
              events: before.events,
            });
            if (after.run) ready += 1;
          }
          expect(ready).toBeLessThan(CENSUS_RUNS.length);
          expect(ready).toBeGreaterThanOrEqual(sample === 1 ? 1 : 0);
        },
      );
    });
  });

  /** @scenario "A trace-level monitor moved with its preconditions decides as before" */
  it("lets the census preconditions both judge and refuse traces", () => {
    const outcomes = CENSUS_PRECONDITIONS.map((rules) =>
      CENSUS_TRACES.map((fields) =>
        preconditions.areMet({
          data: buildExecuteCommand(fields).data,
          preconditions: rules,
          spans: [],
          events: null,
        }),
      ),
    );
    for (const decided of outcomes) {
      expect(decided).toContain(true);
      expect(decided).toContain(false);
    }
  });
});

describe("a conversation-level monitor the move gives the conversation statement", () => {
  const IDLE_SECONDS = 300;
  const conversationMonitor = (input: {
    preconditions: unknown;
    sample: number;
    moved: boolean;
  }) => {
    const row = {
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample: input.sample,
    };
    const moved = input.moved ? movedColumnsOf(row) : null;
    return buildMonitor({
      executionMode: "ON_MESSAGE",
      level: "thread",
      threadIdleTimeout: IDLE_SECONDS,
      preconditions: input.preconditions,
      sample: input.sample,
      mappings: ownMappings,
      ...(moved
        ? {
            query: moved.query,
            endRule: moved.endRule,
            matchPlan: moved.matchPlan,
            preconditionsAfterQuery: true,
          }
        : {}),
    });
  };
  /** The thread path's delayed command: the conversation's last trace, after the idle timeout. */
  const threadCommand = (run: (typeof CENSUS_RUNS)[number]) => ({
    traceId: run.traceId,
    threadId: run.threadId,
    threadIdleTimeout: IDLE_SECONDS,
    ...run.fields,
  });
  /** The same end trace, as the micro-batch sends it once the end check returned its row. */
  const matchedEnd = (run: (typeof CENSUS_RUNS)[number]) => ({
    ...threadCommand(run),
    conversation: { stage: "ended" as const },
    microbatch: { variables: null },
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("maps to the conversation statement and a quiet end of the idle timeout", () => {
    const moved = movedColumnsOf({
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: CENSUS_PRECONDITIONS[0],
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample: 1,
    });

    expect(moved.query).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
    expect(moved.endRule).toEqual({ onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 });
    expect(moved.matchPlan).toMatchObject({
      mode: "conversation_end",
      conditions: [],
      variables: [],
      end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
    });
    expect(moved.notes).toEqual(["conversation_late_end", "conversation_end_by_time"]);
    expect(
      queryRunsAsPreconditions(
        conversationMonitor({ preconditions: CENSUS_PRECONDITIONS[0], sample: 1, moved: true }),
      ),
    ).toBe(true);
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
    "judges each matched end as the thread path judged its command (set $index)",
    async ({ rules }) => {
      let ready = 0;
      for (const run of CENSUS_RUNS) {
        const before = await prepareCommand({
          monitor: conversationMonitor({ preconditions: rules, sample: 1, moved: false }),
          editorFlag: true,
          data: threadCommand(run),
        });
        const after = await prepareCommand({
          monitor: conversationMonitor({ preconditions: rules, sample: 1, moved: true }),
          editorFlag: true,
          data: matchedEnd(run),
        });
        expect({ traceId: run.traceId, ready: after.run !== null, events: after.events }).toEqual({
          traceId: run.traceId,
          ready: before.run !== null,
          events: before.events,
        });
        expect(after.run?.mappings ?? null).toEqual(before.run?.mappings ?? null);
        if (after.run) ready += 1;
      }
      expect(ready).toBeGreaterThan(0);
      expect(ready).toBeLessThan(CENSUS_RUNS.length);
    },
  );

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("queues the thread command of a moved monitor as an end instead of judging it", async () => {
    const [run] = CENSUS_RUNS;
    const after = await prepareCommand({
      monitor: conversationMonitor({ preconditions: [], sample: 1, moved: true }),
      editorFlag: true,
      data: threadCommand(run!),
    });

    expect(after.run).toBeNull();
    expect(after.queued).toHaveLength(1);
  });

  describe.each([1, 0.5])("given the editor flag is off and a sample of %s", (sample) => {
    /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
    it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
      "takes the thread path, sampled by trace id (set $index)",
      async ({ rules }) => {
        for (const run of CENSUS_RUNS) {
          const data = threadCommand(run);
          const before = await prepareCommand({
            monitor: conversationMonitor({ preconditions: rules, sample, moved: false }),
            editorFlag: false,
            data,
          });
          const after = await prepareCommand({
            monitor: conversationMonitor({ preconditions: rules, sample, moved: true }),
            editorFlag: false,
            data,
          });
          expect({ run: after.run, events: after.events, queued: after.queued }).toEqual({
            run: before.run,
            events: before.events,
            queued: [],
          });
        }
      },
    );
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("samples by conversation below a sample of 1, so it keeps other conversations", () => {
    const sample = 0.5;
    const byTrace = CENSUS_RUNS.map((run) =>
      isEvaluationSampled({ traceId: run.traceId, monitorId: "monitor-test", sample }),
    );
    const byConversation = CENSUS_RUNS.map((run) =>
      isEvaluationSampled({
        traceId: `conversation:${run.threadId}`,
        monitorId: "monitor-test",
        sample,
      }),
    );
    const moved = movedColumnsOf({
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: [],
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample,
    });

    expect(byConversation).not.toEqual(byTrace);
    expect(moved.notes).toContain("conversation_sample_subset");
  });
});
