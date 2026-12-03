/**
 * OpenTelemetry's `gen_ai.evaluation.result`, heard as a log record and as a span event.
 * Both lanes deliver at least once, so every delivery here goes through the lane's own filter.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createLogEvaluationResultReport,
  isLogEvaluationResult,
} from "../log-evaluation-result.subscriber.ts";
import {
  createTraceCustomEvaluationSync,
  hasSyncableEvaluations,
} from "../trace-custom-evaluation-sync.subscriber.ts";
import { createOtlpSpan, OCCURRED_AT, TENANT_ID } from "./trace-span-event.fixtures.ts";

const TRACE_ID = "aaaa0000000000000000000000000001";
const SPAN_ID = "bbbb000000000001";
const THIRTY_MINUTES_MS = 30 * 60 * 1000;

const RESULT = {
  "gen_ai.evaluation.name": "studio.probe",
  "gen_ai.evaluation.score.value": "0.5",
  "gen_ai.evaluation.score.label": "relevant",
  "gen_ai.evaluation.explanation": "It answers the question.",
  "gen_ai.response.id": "chatcmpl-123",
};

type LogRecord = Parameters<typeof isLogEvaluationResult>[0];

function logRecord({
  attributes = RESULT,
  ...overrides
}: Partial<LogRecord> & { attributes?: Record<string, string> } = {}): LogRecord {
  return {
    recordId: "a".repeat(64),
    eventName: "gen_ai.evaluation.result",
    wireTraceId: TRACE_ID,
    wireSpanId: SPAN_ID,
    attributesFlatJson: JSON.stringify(attributes),
    acceptedAt: OCCURRED_AT,
    ...overrides,
  };
}

/** A result as an SDK writes it on a span: the score is a double, the rest are strings. */
function spanEvent(
  attributes: Record<string, string> = RESULT,
  timeUnixNano = "1700000000500000000",
): OtlpSpan["events"][number] {
  return {
    name: "gen_ai.evaluation.result",
    timeUnixNano,
    attributes: Object.entries(attributes).map(([key, value]): OtlpKeyValue =>
      key === "gen_ai.evaluation.score.value"
        ? { key, value: { doubleValue: Number(value) } }
        : { key, value: { stringValue: value } },
    ),
  };
}

function spanWith(...events: OtlpSpan["events"]): OtlpSpan {
  return { ...createOtlpSpan(), events };
}

function lanes() {
  const reported: ReportEvaluationCommandData[] = [];
  const deps = {
    reportEvaluation: async (data: ReportEvaluationCommandData) => {
      reported.push(data);
    },
    deriveEvaluatorId: (name: string) => `customeval_${name}`,
  };
  const reportLog = createLogEvaluationResultReport(deps);
  const syncSpan = createTraceCustomEvaluationSync(deps);

  return {
    reported,
    hearLog: async (record: LogRecord) => {
      if (isLogEvaluationResult(record)) await reportLog({ tenantId: TENANT_ID, record });
    },
    hearSpan: async (span: OtlpSpan) => {
      if (!hasSyncableEvaluations({ span })) return;
      await syncSpan({
        tenantId: TENANT_ID,
        traceId: TRACE_ID,
        occurredAt: OCCURRED_AT,
        span,
      });
    },
  };
}

type Lanes = ReturnType<typeof lanes>;

/** Both ways one result can arrive. */
const ARRIVALS: [string, (heard: Lanes, attributes: Record<string, string>) => Promise<void>][] = [
  ["log record", (heard, attributes) => heard.hearLog(logRecord({ attributes }))],
  ["span event", (heard, attributes) => heard.hearSpan(spanWith(spanEvent(attributes)))],
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(OCCURRED_AT));
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each(ARRIVALS)("given a gen_ai.evaluation.result %s", (_arrival, hear) => {
  describe("when it carries every attribute of the convention", () => {
    /** @scenario "Every attribute of the convention is read" */
    it("reports the name, score, label, explanation and response id", async () => {
      const heard = lanes();

      await hear(heard, RESULT);

      expect(heard.reported).toEqual([
        {
          tenantId: TENANT_ID,
          traceId: TRACE_ID,
          evaluationId: expect.stringMatching(/^eval_otel_[a-f0-9]{32}$/),
          evaluatorId: "customeval_studio.probe",
          evaluatorType: "custom",
          evaluatorName: "studio.probe",
          status: "processed",
          score: 0.5,
          passed: null,
          label: "relevant",
          details: "It answers the question.",
          inputs: { "gen_ai.response.id": "chatcmpl-123" },
          error: null,
          errorDetails: null,
          costId: null,
          occurredAt: OCCURRED_AT,
        },
      ]);
    });
  });

  describe("when its label reads like a verdict", () => {
    /** @scenario "A score label is never a pass or a fail" */
    it.each(["pass", "fail"])("keeps the label %s and gives no pass or fail", async (label) => {
      const heard = lanes();

      await hear(heard, { ...RESULT, "gen_ai.evaluation.score.label": label });

      expect(heard.reported).toMatchObject([{ label, passed: null, status: "processed" }]);
    });
  });

  describe("when it carries an error type", () => {
    /** @scenario "A result with an error type is an errored evaluation" */
    it("reports an errored evaluation with no score or label", async () => {
      const heard = lanes();

      await hear(heard, { ...RESULT, "error.type": "timeout" });

      expect(heard.reported).toMatchObject([
        {
          status: "error",
          error: "timeout",
          score: null,
          label: null,
          details: "It answers the question.",
        },
      ]);
    });
  });

  describe("when it has no evaluation name", () => {
    /** @scenario "A result without the required name is no evaluation" */
    it("reports nothing", async () => {
      const heard = lanes();

      await hear(heard, { "gen_ai.evaluation.score.value": "1" });

      expect(heard.reported).toEqual([]);
    });
  });
});

describe("given a gen_ai.evaluation.result log record", () => {
  describe("when its score value is not a finite number", () => {
    /** @scenario "A score value that is not a finite number is no score" */
    it.each(["", "not a number", "Infinity"])("reports no score for %j", async (value) => {
      const heard = lanes();

      await heard.hearLog(
        logRecord({ attributes: { ...RESULT, "gen_ai.evaluation.score.value": value } }),
      );

      expect(heard.reported).toMatchObject([{ score: null, label: "relevant" }]);
    });
  });

  describe("when another result of the same name is on the same span", () => {
    /** @scenario "Two results of the same name on one span both survive" */
    it("reports two evaluation ids", async () => {
      const heard = lanes();

      await heard.hearLog(logRecord());
      await heard.hearLog(logRecord({ recordId: "b".repeat(64) }));

      expect(new Set(heard.reported.map((report) => report.evaluationId)).size).toBe(2);
    });
  });

  describe("when it names its trace but no span", () => {
    /** @scenario "A result that names its trace but no span is an evaluation on the trace" */
    it("reports the evaluation on that trace", async () => {
      const heard = lanes();

      await heard.hearLog(logRecord({ wireSpanId: "" }));

      expect(heard.reported).toMatchObject([{ traceId: TRACE_ID, evaluatorName: "studio.probe" }]);
    });
  });

  describe("when it has no trace id", () => {
    /** @scenario "A result without a trace id stays a plain log" */
    it.each(["", "0".repeat(32)])("mints no job for the trace id %j", async (wireTraceId) => {
      const heard = lanes();

      await heard.hearLog(logRecord({ wireTraceId }));

      expect(heard.reported).toEqual([]);
    });
  });

  describe("when it was accepted more than an hour ago", () => {
    /** @scenario "A record from a resync reports nothing" */
    it("reports nothing", async () => {
      const heard = lanes();
      vi.setSystemTime(new Date(OCCURRED_AT + 2 * THIRTY_MINUTES_MS + 1));

      await heard.hearLog(logRecord());

      expect(heard.reported).toEqual([]);
    });
  });
});

describe("given a log record of any other name", () => {
  it("mints no job", () => {
    expect(isLogEvaluationResult(logRecord({ eventName: "gen_ai.user.message" }))).toBe(false);
  });
});

describe("given a span with gen_ai.evaluation.result events", () => {
  describe("when the span is delivered twice, minutes apart", () => {
    /** @scenario "The same span delivered twice is one evaluation for each result" */
    it("reports the identical evaluations both times", async () => {
      const heard = lanes();
      const span = spanWith(
        spanEvent(),
        spanEvent({ ...RESULT, "gen_ai.evaluation.name": "tone" }),
      );

      await heard.hearSpan(span);
      vi.setSystemTime(new Date(OCCURRED_AT + THIRTY_MINUTES_MS));
      await heard.hearSpan(span);

      expect(heard.reported).toHaveLength(4);
      expect(heard.reported.slice(2)).toEqual(heard.reported.slice(0, 2));
    });
  });

  describe("when two events have the same name, time and attributes", () => {
    /** @scenario "Two results of the same name on one span both survive" */
    it("reports two evaluation ids", async () => {
      const heard = lanes();

      await heard.hearSpan(spanWith(spanEvent(), spanEvent()));

      expect(new Set(heard.reported.map((report) => report.evaluationId)).size).toBe(2);
    });
  });

  describe("when the span also carries our SDK's own event", () => {
    /** @scenario "A span carrying both our SDK's event and the standard event reports both" */
    it("reports one evaluation for each", async () => {
      const heard = lanes();
      const [sdkEvent] = createOtlpSpan([
        { name: "langwatch.evaluation.custom", payload: { name: "toxicity", passed: true } },
      ]).events;

      await heard.hearSpan(spanWith(sdkEvent!, spanEvent()));

      expect(heard.reported).toMatchObject([
        { evaluatorName: "toxicity", passed: true },
        { evaluatorName: "studio.probe", passed: null },
      ]);
    });
  });
});
