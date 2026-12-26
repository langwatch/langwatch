/**
 * OpenTelemetry's `gen_ai.evaluation.result`, heard as a log record and as a span event, through
 * the installed evaluation module to the runs it stores.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import type { OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it, vi } from "vitest";

import { isLogEvaluationResult } from "../log-evaluation-result.subscriber.ts";
import {
  installedEvaluation,
  RESULT,
  RESULT_TRACE_ID,
  resultLogRecord,
} from "./otel-evaluation-result.fixtures.ts";
import { createOtlpSpan, OCCURRED_AT } from "./trace-span-event.fixtures.ts";

const THIRTY_MINUTES_MS = 30 * 60 * 1000;

/** A result as an SDK writes it on a span: the score is a double, the rest are strings. */
function spanEvent(attributes: Record<string, string> = RESULT): OtlpSpan["events"][number] {
  return {
    name: "gen_ai.evaluation.result",
    timeUnixNano: "1700000000500000000",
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

type Installed = Awaited<ReturnType<typeof installedEvaluation>>;

/** Both ways one result can arrive. */
const ARRIVALS: [
  string,
  (evaluation: Installed, attributes: Record<string, string>) => Promise<void>,
][] = [
  ["log record", (evaluation, attributes) => evaluation.hearLog(resultLogRecord({ attributes }))],
  ["span event", (evaluation, attributes) => evaluation.hearSpan(spanWith(spanEvent(attributes)))],
];

describe.each(ARRIVALS)("given a gen_ai.evaluation.result %s", (_arrival, hear) => {
  describe("when it carries every attribute of the convention", () => {
    /** @scenario "Every attribute of the convention is read" */
    it("stores the name, score, label, explanation and response id", async () => {
      const evaluation = await installedEvaluation();

      await hear(evaluation, RESULT);

      expect(await evaluation.runs()).toMatchObject([
        {
          traceId: RESULT_TRACE_ID,
          evaluationId: expect.stringMatching(/^eval_otel_[a-f0-9]{32}$/),
          evaluatorId: "customeval_studioprobe",
          evaluatorType: "custom",
          evaluatorName: "studio.probe",
          status: "processed",
          score: 0.5,
          passed: null,
          label: "relevant",
          details: "It answers the question.",
          inputs: { "gen_ai.response.id": "chatcmpl-123" },
          error: null,
          costId: null,
        },
      ]);
    });
  });

  describe("when its label reads like a verdict", () => {
    /** @scenario "A score label is never a pass or a fail" */
    it.each(["pass", "fail"])("keeps the label %s and gives no pass or fail", async (label) => {
      const evaluation = await installedEvaluation();

      await hear(evaluation, { ...RESULT, "gen_ai.evaluation.score.label": label });

      expect(await evaluation.runs()).toMatchObject([{ label, passed: null, status: "processed" }]);
    });
  });

  describe("when it carries an error type", () => {
    /** @scenario "A result with an error type is an errored evaluation" */
    it("stores an errored evaluation with no score or label", async () => {
      const evaluation = await installedEvaluation();

      await hear(evaluation, { ...RESULT, "error.type": "timeout" });

      expect(await evaluation.runs()).toMatchObject([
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

  describe("when its trace was deleted forever before it arrived", () => {
    /** @scenario An evaluation that finishes after its trace was deleted stores nothing */
    it("stores no evaluation", async () => {
      const evaluation = await installedEvaluation();
      evaluation.deleteTraceForever();

      await hear(evaluation, RESULT);

      expect(await evaluation.runs()).toEqual([]);
    });
  });

  describe("when it has no evaluation name", () => {
    /** @scenario "A result without the required name is no evaluation" */
    it("stores nothing", async () => {
      const evaluation = await installedEvaluation();

      await hear(evaluation, { "gen_ai.evaluation.score.value": "1" });

      expect(await evaluation.runs()).toEqual([]);
    });
  });
});

describe("given a gen_ai.evaluation.result log record", () => {
  describe("when its score value is not a finite number", () => {
    /** @scenario "A score value that is not a finite number is no score" */
    it.each(["", "not a number", "Infinity"])("stores no score for %j", async (value) => {
      const evaluation = await installedEvaluation();

      await evaluation.hearLog(
        resultLogRecord({ attributes: { ...RESULT, "gen_ai.evaluation.score.value": value } }),
      );

      expect(await evaluation.runs()).toMatchObject([{ score: null, label: "relevant" }]);
    });
  });

  describe("when another result of the same name is on the same span", () => {
    /** @scenario "Two results of the same name on one span both survive" */
    it("stores two evaluations", async () => {
      const evaluation = await installedEvaluation();

      await evaluation.hearLog(resultLogRecord());
      await evaluation.hearLog(resultLogRecord({ recordId: "b".repeat(64) }));

      expect(await evaluation.runs()).toHaveLength(2);
    });
  });

  describe("when its request reported the same evaluation before it", () => {
    const result = (passed: string) => ({
      ...RESULT,
      "langwatch.evaluation.id": "eval_sent",
      "langwatch.evaluation.passed": passed,
    });

    /** @scenario "Two results of one evaluation in one log request keep the order they were sent in" */
    it("stores the later result though the earlier one is accepted last", async () => {
      const evaluation = await installedEvaluation();

      await evaluation.hearLog(
        resultLogRecord({ attributes: result("true"), recordId: "b".repeat(64) }),
      );
      await evaluation.hearLog(
        resultLogRecord({ attributes: result("false"), isReportedAgainInRequest: true }),
      );

      expect(await evaluation.runs()).toMatchObject([{ evaluationId: "eval_sent", passed: true }]);
    });

    /** @scenario "A result of a later log request wins over an earlier request with several" */
    it("stores the result of the request received last, however many the other one had", async () => {
      const evaluation = await installedEvaluation();
      const failed = { attributes: result("false") };

      await evaluation.hearLog(
        resultLogRecord({
          attributes: result("true"),
          recordId: "e".repeat(64),
          acceptedAt: OCCURRED_AT + 1,
        }),
      );
      for (const letter of ["b", "c"]) {
        await evaluation.hearLog(
          resultLogRecord({
            ...failed,
            recordId: letter.repeat(64),
            isReportedAgainInRequest: true,
          }),
        );
      }
      await evaluation.hearLog(resultLogRecord({ ...failed, recordId: "d".repeat(64) }));

      expect(await evaluation.runs()).toMatchObject([
        { evaluationId: "eval_sent", passed: true, completedAt: OCCURRED_AT + 1 },
      ]);
    });
  });

  describe("when it names its trace but no span", () => {
    /** @scenario "A result that names its trace but no span is an evaluation on the trace" */
    it("stores the evaluation on that trace", async () => {
      const evaluation = await installedEvaluation();

      await evaluation.hearLog(resultLogRecord({ wireSpanId: "" }));

      expect(await evaluation.runs()).toMatchObject([{ evaluatorName: "studio.probe" }]);
    });
  });

  describe("when it has no trace id", () => {
    /** @scenario "A result without a trace id stays a plain log" */
    it.each(["", "0".repeat(32)])("mints no job for the trace id %j", (wireTraceId) => {
      expect(isLogEvaluationResult(resultLogRecord({ wireTraceId }))).toBe(false);
    });
  });

  describe("when it was accepted more than an hour ago", () => {
    /** @scenario "A record from a resync reports nothing" */
    it("stores nothing", async () => {
      const evaluation = await installedEvaluation();
      vi.setSystemTime(new Date(OCCURRED_AT + 2 * THIRTY_MINUTES_MS + 1));

      await evaluation.hearLog(resultLogRecord());

      expect(await evaluation.runs()).toEqual([]);
    });
  });
});

describe("given a log record of any other name", () => {
  it("mints no job", () => {
    expect(isLogEvaluationResult(resultLogRecord({ eventName: "gen_ai.user.message" }))).toBe(
      false,
    );
  });
});

describe("given a span with gen_ai.evaluation.result events", () => {
  describe("when the span is delivered twice, minutes apart", () => {
    /** @scenario "The same span delivered twice is one evaluation for each result" */
    it("stores one evaluation for each result", async () => {
      const evaluation = await installedEvaluation();
      const span = spanWith(
        spanEvent(),
        spanEvent({ ...RESULT, "gen_ai.evaluation.name": "tone" }),
      );

      await evaluation.hearSpan(span);
      vi.setSystemTime(new Date(OCCURRED_AT + THIRTY_MINUTES_MS));
      await evaluation.hearSpan(span);

      expect(await evaluation.runs()).toMatchObject([
        { evaluatorName: "studio.probe" },
        { evaluatorName: "tone" },
      ]);
    });
  });

  describe("when two events have the same name, time and attributes", () => {
    /** @scenario "Two results of the same name on one span both survive" */
    it("stores two evaluations", async () => {
      const evaluation = await installedEvaluation();

      await evaluation.hearSpan(spanWith(spanEvent(), spanEvent()));

      expect(await evaluation.runs()).toHaveLength(2);
    });
  });

  describe("when the span also carries our SDK's own event", () => {
    /** @scenario "A span carrying both our SDK's event and the standard event reports both" */
    it("stores one evaluation for each", async () => {
      const evaluation = await installedEvaluation();
      const [sdkEvent] = createOtlpSpan([
        { name: "langwatch.evaluation.custom", payload: { name: "toxicity", passed: true } },
      ]).events;

      await evaluation.hearSpan(spanWith(sdkEvent!, spanEvent()));

      expect(await evaluation.runs()).toMatchObject([
        { evaluatorName: "studio.probe", passed: null },
        { evaluatorName: "toxicity", passed: true },
      ]);
    });
  });
});

/** A result carrying every attribute of the langwatch.evaluation extension. */
const EXTENDED = {
  ...RESULT,
  "langwatch.evaluation.id": "eval_sdk_1",
  "langwatch.evaluation.evaluator_id": "evaluator_answer_check",
  "langwatch.evaluation.passed": "true",
  "langwatch.evaluation.is_guardrail": "true",
  "langwatch.evaluation.cost_id": "cost_1",
  "langwatch.evaluation.cost.amount": "0.002",
  "langwatch.evaluation.cost.currency": "USD",
};

describe.each(ARRIVALS)(
  "given a gen_ai.evaluation.result %s with the extension",
  (_arrival, hear) => {
    describe("when it carries every extension attribute", () => {
      /** @scenario "Every extension attribute is read" */
      it("stores the pass, both ids, the guardrail flag and the US dollar cost", async () => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, EXTENDED);

        expect(await evaluation.runs()).toMatchObject([
          {
            evaluationId: "eval_sdk_1",
            evaluatorId: "evaluator_answer_check",
            evaluatorName: "studio.probe",
            evaluatorType: "custom",
            isGuardrail: true,
            status: "processed",
            score: 0.5,
            passed: true,
            label: "relevant",
            details: "It answers the question.",
            costId: "cost_1",
            costUsd: 0.002,
          },
        ]);
      });
    });

    describe("when it is delivered twice", () => {
      /** @scenario "An evaluation id the sender gives is the evaluation's id on every delivery" */
      it("stores one evaluation under the sender's id", async () => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, EXTENDED);
        vi.setSystemTime(new Date(OCCURRED_AT + THIRTY_MINUTES_MS));
        await hear(evaluation, EXTENDED);

        expect(await evaluation.runs()).toMatchObject([{ evaluationId: "eval_sdk_1" }]);
      });
    });

    describe("when its cost names no currency or another one", () => {
      /** @scenario "A cost with no currency is in US dollars and any other currency records none" */
      it.each([
        [undefined, 0.002],
        ["usd", 0.002],
        ["EUR", null],
      ])("records the cost in %s as %s US dollars", async (currency, costUsd) => {
        const evaluation = await installedEvaluation();
        const { "langwatch.evaluation.cost.currency": _usd, ...withoutCurrency } = EXTENDED;

        await hear(
          evaluation,
          currency === undefined
            ? withoutCurrency
            : { ...EXTENDED, "langwatch.evaluation.cost.currency": currency },
        );

        expect(await evaluation.runs()).toMatchObject([{ costUsd }]);
      });
    });

    describe("when it names status processed beside an error", () => {
      /** @scenario "A named status wins over the error type" */
      it("stores a processed run with its verdict and the error message", async () => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, {
          ...EXTENDED,
          "langwatch.evaluation.status": "processed",
          "error.type": "_OTHER",
          "error.message": "judge retried once",
        });

        expect(await evaluation.runs()).toMatchObject([
          { status: "processed", score: 0.5, passed: true, error: "judge retried once" },
        ]);
      });
    });

    describe("when it is skipped with a stray verdict", () => {
      /** @scenario "A skipped result has no verdict" */
      it("stores a skipped run with no score, label or pass", async () => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, { ...EXTENDED, "langwatch.evaluation.status": "skipped" });

        expect(await evaluation.runs()).toMatchObject([
          { status: "skipped", score: null, label: null, passed: null },
        ]);
      });
    });

    describe("when it carries an error message and a stack trace", () => {
      /** @scenario "An error message and stack trace are the evaluation's error" */
      it("stores the message as the error and the stack trace as its details", async () => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, {
          ...RESULT,
          "error.type": "TimeoutError",
          "exception.message": "TimeoutError('judge took too long')",
          "exception.stacktrace": "line 1\nline 2",
        });

        expect(await evaluation.runs()).toMatchObject([
          {
            status: "error",
            error: "TimeoutError('judge took too long')",
            errorDetails: "line 1\nline 2",
            score: null,
          },
        ]);
      });
    });

    describe("when an extension value is not of its kind", () => {
      /** @scenario "An extension value that is not of its kind is ignored" */
      it.each([
        ["langwatch.evaluation.passed", "yes", { passed: null, status: "processed" }],
        ["langwatch.evaluation.passed", "constructor", { passed: null }],
        ["langwatch.evaluation.is_guardrail", "__proto__", { isGuardrail: false }],
        ["langwatch.evaluation.status", "finished", { status: "processed", passed: true }],
        ["langwatch.evaluation.cost.amount", "-1", { costUsd: null }],
      ])("reads %s %j as absent", async (key, value, expected) => {
        const evaluation = await installedEvaluation();

        await hear(evaluation, { ...EXTENDED, [key]: value });

        expect(await evaluation.runs()).toMatchObject([expected]);
      });
    });
  },
);
