/**
 * Topic clustering as a pure value: written and read back as the topic clustering evaluator,
 * refused away from batch level, never tested on a few traces, and its Results tab drill-down.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_JUDGE,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
  type JudgeDraft,
} from "../online-evaluation-judge.ts";
import { testBlockedReason } from "../online-evaluation-test-gate.ts";
import {
  batchSourceSpanMsOf,
  topicItemsWordsOf,
  isTopicClusteringEvaluator,
  topicTracesHrefOf,
} from "../online-evaluation-topics.ts";

const TOPICS: JudgeDraft = { ...DEFAULT_JUDGE, engine: "topics" };

describe("given Topic clustering picked", () => {
  /** @scenario "Test it does not run a topic clustering draft" */
  it("blocks Test it, saying topics are found over a whole window and to save first", () => {
    const reason = testBlockedReason({
      isQueryConfirmed: true,
      hasJudgeIssues: false,
      write: judgeWriteOf({ judge: TOPICS, variables: ["conversation"] }),
      savedCodeEvaluatorId: undefined,
      isCodeChanged: false,
    });

    expect(reason).toBe(
      "Topics are found over a whole window, so Test it cannot group a few traces. Save, and the next window groups its conversations.",
    );
  });

  it("writes the specialised engine, reads it back, and is refused away from batch level", () => {
    const write = judgeWriteOf({ judge: TOPICS, variables: [] });
    expect(write).toMatchObject({
      type: "evaluator",
      evaluatorType: "langwatch/topic_clustering",
      engine: { kind: "specialised", evaluatorType: "langwatch/topic_clustering" },
    });

    const reading = judgeOfEvaluator({ id: "evaluator_1", type: write.type, config: write.config });
    expect(reading.kind === "editable" && reading.judge.engine).toBe("topics");
    expect(judgeIssuesOf({ judge: TOPICS, variables: [], isBatch: true })).toEqual([]);
    expect(judgeIssuesOf({ judge: TOPICS, variables: [], isBatch: false })).toEqual([
      {
        field: "engine",
        message: "Topic clustering runs only at batch level. Pick Batch in What to evaluate.",
      },
    ]);
    expect(isTopicClusteringEvaluator({ type: write.type, config: write.config })).toBe(true);
    expect(isTopicClusteringEvaluator({ type: "code", config: write.config })).toBe(false);
  });

  /** @scenario "Clicking a topic opens the traces filtered to it" */
  it("opens a topic's traces run in the window, quoting a topic with spaces", () => {
    const href = topicTracesHrefOf({
      projectSlug: "web-app",
      monitorId: "mon_1",
      topic: 'Say "hi"',
      start: 10,
      end: 20,
      sourceSpanMs: 5,
    });
    const params = new URLSearchParams(href.split("#all-traces?")[1]);
    expect(href.startsWith("/web-app/traces#all-traces?")).toBe(true);
    expect(params.get("q")).toBe(
      '(evaluator:mon_1 AND evaluatorLabel:"Say \\"hi\\"" AND evaluatorRunAt:>=10 AND evaluatorRunAt:<20)',
    );
    expect(params.get("from")).toBe("5");
    expect(params.get("to")).toBe("20");
  });

  it("reaches back the window and the periods a late catch-up follows it by, else the longest window", () => {
    const hour = 60 * 60 * 1000;
    const day = 24 * hour;
    const zone = "Europe/Amsterdam";
    expect(batchSourceSpanMsOf({ cron: "0 0 * * *", timezone: zone })).toBe(8 * day + hour);
    expect(batchSourceSpanMsOf({ cron: "0 16 * * *", timezone: zone })).toBe(8 * day + hour);
    expect(batchSourceSpanMsOf({ cron: "0 * * * *", timezone: zone })).toBe(9 * hour);
    expect(batchSourceSpanMsOf({ cron: "0 0 * * 1", timezone: zone })).toBe(56 * day + hour);
    expect(batchSourceSpanMsOf({ cron: "0 16 * * *", timezone: zone, windowDays: 14 })).toBe(
      21 * day + hour,
    );
    expect(batchSourceSpanMsOf({ cron: "0 9 * * 1-5", timezone: zone })).toBe(90 * day);
    expect(batchSourceSpanMsOf(null)).toBe(90 * day);
  });
});

describe("topicItemsWordsOf", () => {
  /** @scenario "The Results tab of a topic clustering evaluation counts each conversation once" */
  it("names conversations, traces, or both, as the items are", () => {
    expect(topicItemsWordsOf({ totalItems: 10, conversationItems: 10 })).toBe("10 conversations");
    expect(topicItemsWordsOf({ totalItems: 10, conversationItems: 0 })).toBe("10 traces");
    expect(topicItemsWordsOf({ totalItems: 10, conversationItems: 4 })).toBe(
      "10 conversations and traces",
    );
  });
});
