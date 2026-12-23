/**
 * @vitest-environment node
 * A conversation-level online evaluation's arrivals and ends, queued for the micro-batch and
 * judged once per end. ADR-260.
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import {
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  type MonitorEndRule,
} from "@langwatch/monitor-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EvaluationConversationMarkService } from "../features/execution/services/evaluation-conversation-mark.service.ts";
import { MemoryEvaluationConversationMarkRepository } from "../repositories/memory/memory.evaluation-conversation-mark.repository.ts";
import {
  CONVERSATION_SKIP,
  conversationEndCheckOf,
} from "../rules/evaluation-conversation.rules.ts";
import { isEvaluationSampled } from "../rules/evaluation-sampling.rules.ts";
import {
  matchHarness,
  prepare,
  queryMonitor,
  REFUSING_PRECONDITIONS,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";
const MONITOR = "monitor-test";
const TRACE = "trace-evaluation-test";
const CONVERSATION = "conversation-1";
const QUERY = "SELECT TraceId, ConversationId FROM conversations WHERE TraceCount > 1";

const ON_ATTRIBUTE: MonitorEndRule = {
  onEndedAttribute: true,
  alsoEndsWhen: null,
  quietMinutes: null,
};
const QUIET_ONLY: MonitorEndRule = {
  onEndedAttribute: false,
  alsoEndsWhen: null,
  quietMinutes: 30,
};
const ATTRIBUTE_OR_QUIET: MonitorEndRule = { ...ON_ATTRIBUTE, quietMinutes: 30 };
const QUIET_SECONDS = 30 * 60;

function conversationMonitor(
  input: {
    endRule?: MonitorEndRule;
    query?: string;
    sample?: number;
    preconditions?: unknown;
  } = {},
) {
  const endRule = input.endRule ?? ON_ATTRIBUTE;
  return queryMonitor({
    level: "thread",
    query: input.query ?? QUERY,
    endRule,
    ...(input.sample === undefined ? {} : { sample: input.sample }),
    ...(input.preconditions === undefined ? {} : { preconditions: input.preconditions }),
    plan: deriveMonitorMatchPlan({
      level: "conversation",
      conditions: [],
      selections: [],
      endRule,
      endConditions: [],
    }),
  });
}

/** A conversation monitor whose query and end rule are the move of its idle timeout. */
function movedConversationMonitor(input: { preconditions?: unknown } = {}) {
  return {
    ...conversationMonitor({
      endRule: QUIET_ONLY,
      query: MONITOR_MOVED_CONVERSATION_QUERY,
      ...input,
    }),
    executionMode: "ON_MESSAGE" as const,
    threadIdleTimeout: QUIET_SECONDS,
  };
}

async function queued(harness: ReturnType<typeof matchHarness>) {
  return harness.queue.takeDue({
    projectId: PROJECT,
    monitorId: MONITOR,
    now: Number.MAX_SAFE_INTEGER,
    limit: 100,
  });
}

/** The judged mark over a memory claim store and the runs the test says exist on the trace. */
function markOver(runs: Partial<EvaluationRunData>[] = []) {
  const marks = MemoryEvaluationConversationMarkRepository.create();
  const runsOnTrace = vi.fn(async () => runs as EvaluationRunData[]);
  return {
    marks,
    runsOnTrace,
    service: EvaluationConversationMarkService.create({ marks, runsOnTrace }),
  };
}

const ENDED = { stage: "ended" as const };
const MATCHED = { variables: null };

describe("a conversation-level online evaluation", () => {
  describe("when a trace of the conversation settles", () => {
    /** @scenario "A settled trace of a conversation is queued as an arrival when the end rule reads it" */
    it("queues the trace as an arrival and records nothing", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      const { deps, events } = await prepare({
        monitor: conversationMonitor(),
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION },
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([
        {
          slot: TRACE,
          entry: {
            ticks: 0,
            data: expect.objectContaining({ traceId: TRACE, conversation: { stage: "arrival" } }),
          },
        },
      ]);
    });

    /** @scenario "An end rule with quiet minutes only queues nothing on arrival" */
    it("queues nothing when only quiet minutes end the conversation", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      const { events } = await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION, conversation: { stage: "arrival" } },
      });

      expect(events).toEqual([]);
      expect(await queued(harness)).toEqual([]);
    });

    /** @scenario "A trace with no conversation is never judged at conversation level" */
    it("judges and queues nothing without a conversation id", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      const { deps, events } = await prepare({
        monitor: conversationMonitor({ endRule: ATTRIBUTE_OR_QUIET }),
        harness,
        attempt: 1,
        overrides: { threadIdleTimeout: QUIET_SECONDS },
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });

    /** @scenario "A stored conversation-level query over traces judges nothing until saved again" */
    it("skips a stored query over traces with no run", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      const { deps, events } = await prepare({
        monitor: conversationMonitor({ query: "SELECT TraceId FROM traces WHERE 1 = 1" }),
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION },
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
      expect(CONVERSATION_SKIP.oldQuery).toContain("save it again");
    });
  });

  describe("when the delayed thread command runs after the quiet minutes", () => {
    /** @scenario "The quiet command queues the conversation's end on its last trace" */
    it("queues its trace as the conversation's end", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION, threadIdleTimeout: QUIET_SECONDS },
      });

      expect(await queued(harness)).toEqual([
        {
          slot: `end:${TRACE}`,
          entry: { ticks: 0, data: expect.objectContaining({ conversation: ENDED }) },
        },
      ]);
    });
  });

  describe("when the micro-batch queue refuses the quiet end", () => {
    let harness: ReturnType<typeof matchHarness>;

    beforeEach(() => {
      harness = matchHarness({ withMicrobatch: true, conversationMarks: markOver().service });
      vi.spyOn(harness.queue, "enqueue").mockResolvedValue("full");
    });

    /** @scenario "A quiet end the full queue refuses is judged by its thread command" */
    it("judges the end on the thread path, on its preconditions", async () => {
      const command = { threadId: CONVERSATION, threadIdleTimeout: QUIET_SECONDS };

      const first = await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: command,
      });
      const other = matchHarness({ withMicrobatch: true });
      vi.spyOn(other.queue, "enqueue").mockResolvedValue("full");
      const refused = await prepare({
        monitor: conversationMonitor({
          endRule: QUIET_ONLY,
          preconditions: REFUSING_PRECONDITIONS,
        }),
        harness: other,
        attempt: 1,
        overrides: command,
      });

      expect(first.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(await queued(harness)).toEqual([]);
      expect(refused.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A quiet end the full queue refuses is judged by its thread command" */
    it("drops a per-trace end check, leaving the end to the thread command", async () => {
      const { deps } = await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: {
          threadId: CONVERSATION,
          threadIdleTimeout: QUIET_SECONDS,
          conversation: ENDED,
        },
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });
  });

  describe("when a trace's own quiet end runs after the quiet minutes", () => {
    /** @scenario "The quiet command queues the conversation's end on its last trace" */
    it("queues that trace as the conversation's end", async () => {
      const harness = matchHarness({ withMicrobatch: true });

      await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: {
          threadId: CONVERSATION,
          threadIdleTimeout: QUIET_SECONDS,
          conversation: ENDED,
        },
      });

      expect(await queued(harness)).toEqual([
        {
          slot: `end:${TRACE}`,
          entry: { ticks: 0, data: expect.objectContaining({ conversation: ENDED }) },
        },
      ]);
    });
  });

  describe("when release_online_evaluations_editor is off", () => {
    /** @scenario "Without the flag a quiet end per trace is dropped" */
    it("drops a trace's quiet end without reading the trace", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });

      const quiet = await prepare({
        monitor: conversationMonitor({ endRule: QUIET_ONLY }),
        harness,
        attempt: 1,
        overrides: {
          threadId: CONVERSATION,
          threadIdleTimeout: QUIET_SECONDS,
          conversation: ENDED,
        },
      });

      expect(quiet.events).toEqual([]);
      expect(quiet.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(quiet.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });

    /** @scenario "Without the flag a moved conversation keeps its thread command" */
    it("runs a moved monitor's thread command on its preconditions, and drops an edited one", async () => {
      const command = { threadId: CONVERSATION, threadIdleTimeout: QUIET_SECONDS };
      const judged = async (monitor: ReturnType<typeof movedConversationMonitor>) => {
        const harness = matchHarness({ withMicrobatch: true, flag: false });
        const { deps } = await prepare({ monitor, harness, attempt: 1, overrides: command });
        expect(await queued(harness)).toEqual([]);
        return deps.evaluations.executeForTrace.mock.calls.length;
      };
      const moved = movedConversationMonitor();

      expect(await judged(moved)).toBe(1);
      expect(
        await judged(movedConversationMonitor({ preconditions: REFUSING_PRECONDITIONS })),
      ).toBe(0);
      expect(await judged({ ...moved, threadIdleTimeout: QUIET_SECONDS * 2 })).toBe(0);
      expect(await judged({ ...moved, query: QUERY })).toBe(0);
    });

    /** @scenario "Without the flag a marked arrival and the thread command are both dropped" */
    it("drops a marked arrival and the thread command without reading the trace", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });
      const monitor = conversationMonitor({
        endRule: ATTRIBUTE_OR_QUIET,
        preconditions: REFUSING_PRECONDITIONS,
      });

      const arrival = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION, conversation: { stage: "arrival" } },
      });
      const thread = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION, threadIdleTimeout: QUIET_SECONDS },
      });

      expect(arrival.events).toEqual([]);
      expect(arrival.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(arrival.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(thread.events).toEqual([]);
      expect(thread.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(thread.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });
  });

  describe("when the monitor's query was cleared after an arrival check was queued", () => {
    /** @scenario "An arrival check whose monitor no longer runs a conversation query is dropped" */
    it("drops the arrival without reading the trace", async () => {
      const harness = matchHarness({ withMicrobatch: true });
      const monitor = { ...conversationMonitor({ endRule: ATTRIBUTE_OR_QUIET }), query: null };

      const arrival = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION, conversation: { stage: "arrival" } },
      });

      expect(arrival.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(arrival.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });
  });

  describe("when the monitor's query was cleared after a quiet end was sent", () => {
    /** @scenario "A quiet end whose monitor no longer runs a conversation query is dropped" */
    it("drops the quiet end without reading the trace", async () => {
      const harness = matchHarness({ withMicrobatch: true });
      const monitor = { ...conversationMonitor({ endRule: QUIET_ONLY }), query: null };

      const quiet = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: {
          threadId: CONVERSATION,
          threadIdleTimeout: QUIET_SECONDS,
          conversation: ENDED,
        },
      });

      expect(quiet.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(quiet.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });
  });

  describe("when it samples part of the conversations", () => {
    /** @scenario "A conversation is sampled by its id, the same for every trace" */
    it("puts every trace of one conversation in the sample, or none", async () => {
      const harness = matchHarness({ withMicrobatch: true });
      const monitor = conversationMonitor({ sample: 0.5 });
      const conversations = Array.from({ length: 8 }, (_, index) => `conversation-${index + 1}`);
      const tracesOf = (conversation: string) =>
        Array.from({ length: 3 }, (_, index) => `${conversation}-trace-${index}`);

      for (const conversation of conversations) {
        for (const traceId of tracesOf(conversation)) {
          await prepare({
            monitor,
            harness,
            attempt: 1,
            traceId,
            overrides: { threadId: conversation },
          });
        }
      }

      const queuedIds = new Set((await queued(harness)).map(({ entry }) => entry?.data.traceId));
      const expected = conversations.map((conversation) => ({
        conversation,
        sampled: isEvaluationSampled({
          traceId: `conversation:${conversation}`,
          monitorId: MONITOR,
          sample: 0.5,
        }),
      }));
      expect(new Set(expected.map(({ sampled }) => sampled))).toEqual(new Set([true, false]));
      for (const { conversation, sampled } of expected) {
        const traces = tracesOf(conversation);
        expect(traces.map((traceId) => queuedIds.has(traceId))).toEqual(traces.map(() => sampled));
      }
    });

    /** @scenario "Without the flag a conversation-level monitor with a query judges no conversation" */
    it("reads and judges no trace when the flag is off", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });
      const monitor = conversationMonitor({ sample: 0.5 });
      const traceIds = Array.from({ length: 24 }, (_, index) => `trace-${index}`);

      let read = 0;
      for (const traceId of traceIds) {
        const run = await prepare({
          monitor,
          harness,
          attempt: 1,
          traceId,
          overrides: { threadId: CONVERSATION, threadIdleTimeout: QUIET_SECONDS },
        });
        read += vi.mocked(run.deps.traces.getEvaluationSpans).mock.calls.length;
      }

      expect(read).toBe(0);
    });

    /** @scenario "One command reads the flag once, for its sample and its route" */
    it("routes by the flag answer it sampled with, even when the flag flips", async () => {
      const harness = matchHarness({ withMicrobatch: true });
      harness.flags.isEnabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      const run = await prepare({
        monitor: conversationMonitor(),
        harness,
        attempt: 1,
        overrides: { threadId: CONVERSATION },
      });

      expect(harness.flags.isEnabled).toHaveBeenCalledTimes(1);
      expect(run.deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect((await queued(harness)).map(({ entry }) => entry?.data.traceId)).toEqual([TRACE]);
    });
  });

  describe("when the micro-batch sends a matched end", () => {
    /** @scenario "The same end is judged once" */
    it("drops a second matched command for the same end trace", async () => {
      const mark = markOver();
      const harness = matchHarness({ withMicrobatch: true, conversationMarks: mark.service });
      const monitor = conversationMonitor({ endRule: ATTRIBUTE_OR_QUIET });
      const end = { threadId: CONVERSATION, conversation: ENDED, microbatch: MATCHED };

      const first = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { ...end, evaluationId: "evaluation-arrival" },
      });
      const second = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { ...end, evaluationId: "evaluation-quiet", threadIdleTimeout: QUIET_SECONDS },
      });

      expect(first.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(second.events).toEqual([]);
      expect(second.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A redelivered matched end is still judged" */
    it("judges the same command delivered twice", async () => {
      const mark = markOver();
      const harness = matchHarness({ withMicrobatch: true, conversationMarks: mark.service });
      const monitor = conversationMonitor();
      const end = { threadId: CONVERSATION, conversation: ENDED, microbatch: MATCHED };

      await prepare({ monitor, harness, attempt: 1, overrides: end });
      const again = await prepare({ monitor, harness, attempt: 1, overrides: end });

      expect(again.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "The judged mark survives a lost claim through the run" */
    it("drops an end whose claim is gone when a run of the evaluation is on the end trace", async () => {
      const mark = markOver([
        { evaluatorId: MONITOR, evaluationId: "evaluation-arrival", status: "processed" },
      ]);
      mark.marks.forgetAll();
      const harness = matchHarness({ withMicrobatch: true, conversationMarks: mark.service });

      const { deps, events } = await prepare({
        monitor: conversationMonitor(),
        harness,
        attempt: 1,
        overrides: {
          threadId: CONVERSATION,
          conversation: ENDED,
          microbatch: MATCHED,
          evaluationId: "evaluation-quiet",
        },
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(mark.runsOnTrace).toHaveBeenCalledWith({ projectId: PROJECT, traceId: TRACE });
    });

    /** @scenario "A resumed conversation is judged again at its new end" */
    it("judges the conversation again at a new end trace", async () => {
      const mark = markOver();
      const harness = matchHarness({ withMicrobatch: true, conversationMarks: mark.service });
      const monitor = conversationMonitor();
      const end = { threadId: CONVERSATION, conversation: ENDED, microbatch: MATCHED };

      await prepare({
        monitor,
        harness,
        attempt: 1,
        traceId: "t1",
        overrides: { ...end, evaluationId: "evaluation-t1" },
      });
      const resumed = await prepare({
        monitor,
        harness,
        attempt: 1,
        traceId: "t2",
        overrides: { ...end, evaluationId: "evaluation-t2" },
      });

      expect(resumed.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the flag turns off after the micro-batch matched an end", () => {
    const MATCHED_END = { threadId: CONVERSATION, conversation: ENDED, microbatch: MATCHED };

    /** @scenario "A matched quiet end goes back to the thread path when the flag turned off" */
    it("judges a moved monitor's quiet end on the thread path", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });

      const quiet = await prepare({
        monitor: movedConversationMonitor(),
        harness,
        attempt: 1,
        overrides: { ...MATCHED_END, threadIdleTimeout: QUIET_SECONDS },
      });

      expect(quiet.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(await queued(harness)).toEqual([]);
    });

    /** @scenario "A matched quiet end goes back to the thread path when the flag turned off" */
    it("drops a moved monitor's quiet end when another command already judged that end", async () => {
      const mark = markOver();
      const monitor = movedConversationMonitor();
      const end = { ...MATCHED_END, threadIdleTimeout: QUIET_SECONDS };
      const on = matchHarness({ withMicrobatch: true, conversationMarks: mark.service });
      const off = matchHarness({
        withMicrobatch: true,
        flag: false,
        conversationMarks: mark.service,
      });

      const marked = await prepare({
        monitor,
        harness: on,
        attempt: 1,
        overrides: { ...end, evaluationId: "evaluation-first" },
      });
      const quiet = await prepare({
        monitor,
        harness: off,
        attempt: 1,
        overrides: { ...end, evaluationId: "evaluation-again" },
      });

      expect(marked.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(quiet.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A matched quiet end goes back to the thread path when the flag turned off" */
    it("checks the stored preconditions on the thread path", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });

      const quiet = await prepare({
        monitor: movedConversationMonitor({ preconditions: REFUSING_PRECONDITIONS }),
        harness,
        attempt: 1,
        overrides: { ...MATCHED_END, threadIdleTimeout: QUIET_SECONDS },
      });

      expect(quiet.deps.traces.getEvaluationSpans).toHaveBeenCalledTimes(1);
      expect(quiet.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A matched end of a query the editor wrote is dropped when the flag turned off" */
    it("drops both a quiet and a marked end of a query the editor wrote", async () => {
      const harness = matchHarness({ withMicrobatch: true, flag: false });
      const monitor = conversationMonitor({ endRule: ATTRIBUTE_OR_QUIET });

      const quiet = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { ...MATCHED_END, threadIdleTimeout: QUIET_SECONDS },
      });
      const marked = await prepare({ monitor, harness, attempt: 1, overrides: MATCHED_END });

      expect(quiet.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(marked.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await queued(harness)).toEqual([]);
    });
  });
});

describe("the end check statement", () => {
  /** @scenario "The end check statement is built from the end rule, never from the query" */
  it("reads the end attribute on spans, or the condition, and never the query", () => {
    const check = conversationEndCheckOf({
      onEndedAttribute: true,
      alsoEndsWhen: "Attributes['metadata.status'] = 'closed'",
      quietMinutes: 30,
    });

    expect(check).toEqual({
      endsOnArrival: true,
      statement:
        "SELECT TraceId FROM traces WHERE " +
        "(TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.conversation.ended'] = 'true')) " +
        "OR (Attributes['metadata.status'] = 'closed')",
    });
    expect(conversationEndCheckOf(QUIET_ONLY)).toEqual({ endsOnArrival: false });
  });
});
