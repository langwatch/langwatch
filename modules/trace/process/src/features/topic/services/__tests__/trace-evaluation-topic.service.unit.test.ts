/**
 * Trace labels a trace with a topic its project's topic evaluation found.
 * Spec: modules/trace/specs/trace-evaluation-topic.feature
 */
import type { AssignTopicCommandData } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceEvaluationTopicService } from "../trace-evaluation-topic.service.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const REPORTED_AT = 1_000 * DAY_MS;

function harness({ anchors }: { anchors: Map<string, number> }) {
  const sent: AssignTopicCommandData[] = [];
  const warnings: string[] = [];
  const asked: { tenantId: string; traces: readonly { traceId: string; nearMs: number }[] }[] = [];
  const service = TraceEvaluationTopicService.create({
    anchors: {
      traceAnchors: ({ tenantId, traces }) => {
        asked.push({ tenantId, traces });
        return Promise.resolve(anchors);
      },
    },
    assign: (input) => {
      sent.push(input);
      return Promise.resolve();
    },
    logger: { warn: (_payload, message) => warnings.push(message) },
  });
  return { service, sent, warnings, asked };
}

const input = {
  projectId: "project_1",
  traceId: "trace_1",
  topicId: "topic_1",
  topicName: "Billing",
  nearMs: REPORTED_AT,
  sourceEventId: "event_1",
};

describe("TraceEvaluationTopicService", () => {
  /** @scenario "An evaluation topic is stamped with its trace's OccurredAt and clears the subtopic" */
  it("sends one assignment at the trace's OccurredAt with an empty subtopic", async () => {
    const h = harness({ anchors: new Map([["trace_1", REPORTED_AT - DAY_MS]]) });

    await h.service.assign(input);

    expect(h.asked).toEqual([
      { tenantId: "project_1", traces: [{ traceId: "trace_1", nearMs: REPORTED_AT }] },
    ]);
    expect(h.sent).toEqual([
      {
        tenantId: "project_1",
        traceId: "trace_1",
        topicId: "topic_1",
        topicName: "Billing",
        subtopicId: "",
        subtopicName: null,
        isIncremental: true,
        occurredAt: REPORTED_AT - DAY_MS,
      },
    ]);
  });

  /** @scenario "A trace not stored within reach is skipped" */
  it("sends nothing and logs the skip when the trace is not stored within reach", async () => {
    const h = harness({ anchors: new Map() });

    await h.service.assign(input);

    expect(h.sent).toEqual([]);
    expect(h.warnings).toEqual([
      "skipped an evaluation topic whose trace is not stored within reach",
    ]);
  });
});
