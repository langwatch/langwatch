/**
 * The move's cap rounding, its saved backfill position and the ids it derives.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { KSUID_REGEX, parse } from "@langwatch/ksuid";
import { TOPIC_CONVERSATION_STATEMENT, TOPIC_TRACE_STATEMENT } from "@langwatch/topic-contract";
import { describe, expect, it } from "vitest";

import { nextDailySlot } from "../topic-clustering-process.rules.ts";
import {
  backfillCheckpointOf,
  doesAutomationNameEvaluation,
  doesMonitorRunAfter,
  isUntouchedSystemMonitor,
  parseBackfillCheckpoint,
  topicMoveBackfillWindow,
  topicMoveFirstWindowStartMs,
  topicMoveDailyCapUsd,
  topicMoveObjectId,
  topicMoveStatement,
} from "../topic-move.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("what follows an evaluation", () => {
  const monitorId = "monitor_topics";
  const evaluatorId = "evaluator_topics";
  const automation = { monitorId: null, filters: {}, filterQuery: null, query: null };

  /** @scenario "A Topics evaluation something else follows stays" */
  it.each([
    ["follows it", { monitorId }, true],
    ["filters on it", { filters: { "evaluations.label": { [monitorId]: ["Billing"] } } }, true],
    ["names it in its filter query", { filterQuery: `evaluator:${monitorId}` }, true],
    ["names it in its query", { query: `SELECT 1 WHERE EvaluatorId = '${monitorId}'` }, true],
    ["filters on its evaluator's id", { filters: { "metadata.key": [evaluatorId] } }, true],
    ["names its evaluator's id", { query: `WHERE EvaluatorId = '${evaluatorId}'` }, true],
    ["filters on its name", { filters: { "evaluations.name": ["Topics"] } }, true],
    ["names it after a line break", { query: "WHERE EvaluatorName =\nTopics" }, true],
    ["names it lowered", { query: "WHERE lower(EvaluatorName) = 'topics'" }, true],
    ["reads another word", { query: "WHERE TopicId = 'x' AND SubtopicsCount > 1" }, false],
    ["follows another one", { monitorId: "monitor_other" }, false],
  ])("reads an automation that %s", (_case, conditions, follows) => {
    const read = { automation: { ...automation, ...conditions }, monitorId, evaluatorId };
    expect(doesAutomationNameEvaluation(read)).toBe(follows);
  });

  /** @scenario "A Topics evaluation something else follows stays" */
  it.each([
    ["the plan names it", { matchPlan: { runsAfter: [monitorId] } }, true],
    ["the query names it", { query: `SELECT 1 WHERE EvaluatorId = '${monitorId}'` }, true],
    ["neither names it", { query: "SELECT 1", matchPlan: { runsAfter: ["monitor_b"] } }, false],
    ["it has no query", {}, false],
  ])("reads whether an evaluation runs after it when %s", (_case, fields, follows) => {
    const monitor = fields as Parameters<typeof doesMonitorRunAfter>[0]["monitor"];
    expect(doesMonitorRunAfter({ monitor, monitorId })).toBe(follows);
  });
});

describe("isUntouchedSystemMonitor", () => {
  const createdAt = new Date("2026-12-20T03:00:00.000Z");
  const monitor = {
    systemCreated: true,
    enabled: true,
    createdById: null,
    updatedById: null,
    createdAt,
    updatedAt: createdAt,
  };

  /** @scenario "An evaluation written since it was created is not read as untouched" */
  it.each([
    ["never written again", {}, true],
    ["its first write took a moment", { updatedAt: new Date(createdAt.getTime() + 1_000) }, true],
    ["switched on a moment later", { updatedAt: new Date(createdAt.getTime() + 1_001) }, false],
    ["switched off at once", { enabled: false }, false],
    ["edited by a member at once", { updatedById: "user_1" }, false],
  ])("reads one that was %s", (_case, patch, expected) => {
    expect(isUntouchedSystemMonitor({ ...monitor, ...patch })).toBe(expected);
  });
});

describe("topicMoveStatement", () => {
  /** @scenario "The move writes the statements every topic evaluation of LangWatch's reads" */
  it("answers the contract's statement for each level, as earlier releases saved it", () => {
    expect(topicMoveStatement("trace")).toBe(TOPIC_TRACE_STATEMENT);
    expect(topicMoveStatement("conversation")).toBe(TOPIC_CONVERSATION_STATEMENT);
    expect(TOPIC_TRACE_STATEMENT).toBe(
      "SELECT TraceId,\n  CapturedInput AS input\nFROM traces\n" +
        "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}\n" +
        "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
    );
    expect(TOPIC_CONVERSATION_STATEMENT).toBe(
      "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS conversation\n" +
        "FROM conversations\n" +
        "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}\n" +
        "  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
    );
  });
});

describe("topicMoveObjectId", () => {
  /** @scenario "Every pass targets the same evaluator and online evaluation, derived from the project" */
  it("derives one KSUID per resource and project, the same on every call", () => {
    const id = (resource: "monitor" | "evaluator", projectId: string) =>
      topicMoveObjectId({ resource, projectId, environment: "prod" });

    const monitor = id("monitor", "project_a");

    expect(monitor).toBe(id("monitor", "project_a"));
    expect(monitor).toMatch(KSUID_REGEX);
    expect(parse(monitor).resource).toBe("monitor");
    expect(parse(id("evaluator", "project_a")).resource).toBe("evaluator");
    expect(new Set([monitor, id("monitor", "project_b"), id("evaluator", "project_a")]).size).toBe(
      3,
    );
  });
});

describe("topicMoveDailyCapUsd", () => {
  describe("given a daily spend whose double is a whole number of cents", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("adds no cent from float noise", () => {
      expect(topicMoveDailyCapUsd(0.55)).toBe(1.1);
      expect(topicMoveDailyCapUsd(0.6)).toBe(1.2);
    });
  });

  describe("given a daily spend with a fraction of a cent", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("rounds up to the next cent", () => {
      expect(topicMoveDailyCapUsd(0.55001)).toBe(1.11);
      expect(topicMoveDailyCapUsd(0.550000001)).toBe(1.11);
    });
  });

  describe("given little or no spend", () => {
    /** @scenario "A project with little or no clustering spend gets the floor of 1 USD" */
    it("answers the 1 USD floor", () => {
      expect(topicMoveDailyCapUsd(0)).toBe(1);
      expect(topicMoveDailyCapUsd(0.3)).toBe(1);
    });
  });
});

describe("the backfill's saved position", () => {
  describe("when a position with its window is saved and read back", () => {
    /** @scenario "A resumed backfill reads the window it started with" */
    it("returns the same window and last trace", () => {
      const saved = backfillCheckpointOf({
        window: { sinceMs: 100, beforeMs: 200 },
        after: [150, "trace:with:colons"],
      });

      expect(parseBackfillCheckpoint(saved)).toEqual({
        window: { sinceMs: 100, beforeMs: 200 },
        after: [150, "trace:with:colons"],
      });
    });
  });

  describe("when only the window is saved, before the first result", () => {
    it("returns the window and no last trace", () => {
      const saved = backfillCheckpointOf({ window: { sinceMs: 100, beforeMs: 200 } });

      expect(parseBackfillCheckpoint(saved)).toEqual({ window: { sinceMs: 100, beforeMs: 200 } });
    });
  });

  describe("given nothing saved", () => {
    it("reads no position", () => {
      expect(parseBackfillCheckpoint(null)).toEqual({});
    });
  });
});

describe("the first live window and the backfill window", () => {
  const projectId = "project_a";
  const slotMs = nextDailySlot({ projectId, afterMs: Date.UTC(2026, 11, 19) });

  /** @scenario "A held backfill that runs after live windows gives each trace exactly one result" */
  it("starts the first window one day before the last slot at or before creation", () => {
    const createdAtMs = slotMs + 5 * 60 * 60 * 1000;

    expect(topicMoveFirstWindowStartMs({ projectId, createdAtMs })).toBe(slotMs - DAY_MS);
  });

  /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
  it("moves the first window by one day between creation a minute before and after the slot", () => {
    const before = topicMoveFirstWindowStartMs({ projectId, createdAtMs: slotMs - 60_000 });
    const onSlot = topicMoveFirstWindowStartMs({ projectId, createdAtMs: slotMs });
    const after = topicMoveFirstWindowStartMs({ projectId, createdAtMs: slotMs + 60_000 });

    expect(before).toBe(slotMs - 2 * DAY_MS);
    expect(onSlot).toBe(slotMs - DAY_MS);
    expect(after).toBe(slotMs - DAY_MS);
  });

  /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
  it("reads the 30 days that end exactly where the first window starts", () => {
    expect(topicMoveBackfillWindow({ beforeMs: slotMs })).toEqual({
      sinceMs: slotMs - 30 * DAY_MS,
      beforeMs: slotMs,
    });
  });
});
