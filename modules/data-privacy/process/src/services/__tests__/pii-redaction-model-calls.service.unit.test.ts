import {
  LangevalsPiiDetectionError,
  type PiiDetectionOutcome,
  type PiiDetectionRequest,
} from "@langwatch/evaluation-contract";
import { holdsForeignText } from "@langwatch/observability";
import { describe, expect, it } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import type { ModelCallContext } from "../../rules/pii-redaction-model.rules.ts";
import type {
  PiiAnalysisMetricsOtelService,
  PiiAnalysisOutcome,
} from "../pii-analysis-metrics-otel.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";

class RecordingMetrics implements Pick<
  PiiAnalysisMetricsOtelService,
  "analysisCalled" | "analysisObserved" | "analysisFinished"
> {
  readonly finished: PiiAnalysisOutcome[] = [];
  observed = 0;
  called = 0;
  analysisCalled(): void {
    this.called += 1;
  }
  analysisObserved(): void {
    this.observed += 1;
  }
  analysisFinished(outcome: PiiAnalysisOutcome): void {
    this.finished.push(outcome);
  }
}

function setup(answer: (input: PiiDetectionRequest) => Promise<PiiDetectionOutcome>) {
  const requests: PiiDetectionRequest[] = [];
  const metrics = new RecordingMetrics();
  const channel = {
    detect: (input: PiiDetectionRequest) => {
      requests.push(input);
      return answer(input);
    },
  };
  const service = PiiRedactionModelCallsService.create({ channel, metrics, timeoutMs: 60_000 });
  return { requests, metrics, service };
}

/** The model's service over a channel that takes split calls, recording each call's context. */
function splittingSetup(answer: (input: PiiDetectionRequest) => Promise<PiiDetectionOutcome>) {
  const contexts: (ModelCallContext | undefined)[] = [];
  const channel: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: (input, options) => {
      contexts.push(options?.context);
      return answer(input);
    },
  };
  const service = PiiRedactionModelCallsService.create({
    channel,
    metrics: new RecordingMetrics(),
    timeoutMs: 60_000,
  });
  return { contexts, service };
}

/** Two pieces of a split span, asked as one split call. */
function askPieces(service: PiiRedactionModelCallsService) {
  return service.answers({
    pieces: ["Maria van der Berg", "in Utrecht"],
    textOf: (piece) => piece,
    piiRedactionLevel: "STRICT",
    signal: new AbortController().signal,
    context: "split",
  });
}

describe("PiiRedactionModelCallsService", () => {
  describe("when the pieces of a split span are asked (ADR-207)", () => {
    /** @scenario "A piece that fails three times sends the whole span to the local check and nothing is stored unmasked" */
    it("pairs each piece with the model's findings and masked text, sent as a split call", async () => {
      const { contexts, service } = splittingSetup(async () => ({
        kind: "detected",
        results: [
          { status: "processed", raw_response: { results: [], anonymized: "<PERSON>" } },
          { status: "skipped" },
        ],
      }));

      expect(await askPieces(service)).toEqual([
        { piece: "Maria van der Berg", findings: [], anonymized: "<PERSON>" },
        { piece: "in Utrecht", findings: undefined, anonymized: null },
      ]);
      expect(contexts).toEqual(["split"]);
    });

    /** @scenario "A piece that fails three times sends the whole span to the local check and nothing is stored unmasked" */
    it("refuses a channel that takes no split calls, sending nothing", async () => {
      const { requests, service } = setup(async () => ({ kind: "detected", results: [] }));

      await expect(askPieces(service)).rejects.toThrow("the model's channel takes no split calls");
      expect(requests).toHaveLength(0);
    });

    /** @scenario "A piece that fails three times sends the whole span to the local check and nothing is stored unmasked" */
    it("refuses a model that is not configured, a missing result and a failed one", async () => {
      const refusals: [PiiDetectionOutcome, string][] = [
        [{ kind: "not_configured" }, "the model is not configured"],
        [
          { kind: "detected", results: [{ status: "processed", raw_response: {} }] },
          "the model returned no result for split text 1",
        ],
        [
          {
            kind: "detected",
            results: [
              { status: "processed", raw_response: {} },
              {
                status: "error",
                error_type: "EVALUATOR_ERROR",
                details: "model out of memory",
                traceback: [],
              },
            ],
          },
          "model out of memory",
        ],
      ];
      for (const [outcome, message] of refusals) {
        const { service } = splittingSetup(async () => outcome);
        await expect(askPieces(service)).rejects.toThrow(message);
      }
    });
  });

  describe("when the service answers a text with an error", () => {
    /** @scenario "An error that quotes another service's answer is logged without it" */
    it("marks the refusal of every call, so a log drops its sentence", async () => {
      const failed: PiiDetectionOutcome = {
        kind: "detected",
        results: [
          { status: "error", error_type: "EVALUATOR_ERROR", details: "read: Ana", traceback: [] },
        ],
      };
      const { service } = splittingSetup(async () => failed);
      const input = { text: "Ana", projectId: "project-1", entities: ["PERSON"] };
      const calls = [
        service.answer({ ...input, piiRedactionLevel: "ESSENTIAL" }),
        service.answerText({ ...input, minThreshold: 0.5 }),
      ];

      for (const call of calls) {
        const error = await call.then(
          () => expect.fail("the call was answered"),
          (refusal: unknown) => refusal,
        );
        expect(String(error)).toContain("read: Ana");
        expect(holdsForeignText(error)).toBe(true);
      }
    });
  });

  describe("when it asks a call of pieces", () => {
    const ask = (
      service: PiiRedactionModelCallsService,
      extra: { piiRedactionLevel: "ESSENTIAL" | "STRICT"; entities?: string[] },
    ) =>
      service.answersAttempt({
        pieces: ["hi Ana", LONG],
        textOf: (piece) => piece,
        projectId: "project-1",
        ...extra,
      });
    const LONG = `${"a".repeat(260_000)} reach ana@example.com`;

    /** @scenario "The model request asks for the level's entities" */
    it("asks for the level's entities and sends every text whole", async () => {
      const { requests, metrics, service } = setup(async () => ({
        kind: "detected",
        results: [
          { status: "processed", raw_response: { anonymized: "hi <PERSON>", results: [] } },
          { status: "skipped" },
        ],
      }));

      const attempt = await ask(service, { piiRedactionLevel: "ESSENTIAL" });

      expect(attempt).toMatchObject({
        kind: "answered",
        answers: [
          { piece: "hi Ana", findings: [], anonymized: "hi <PERSON>" },
          { piece: LONG, findings: [], anonymized: LONG },
        ],
      });
      expect(requests[0]!.projectId).toBe("project-1");
      expect(requests[0]!.texts).toEqual(["hi Ana", LONG]);
      expect(requests[0]!.entities).toContain("US_SSN");
      expect(requests[0]!.entities).not.toContain("PERSON");
      expect(metrics.called).toBe(1);
      expect(metrics.finished).toEqual(["processed", "skipped"]);
    });

    /** @scenario "The model request asks for the level's entities" */
    it("sends a custom level's chosen entities instead of the level's list", async () => {
      const { requests, service } = setup(async (input) => ({
        kind: "detected",
        results: input.texts.map(() => ({ status: "skipped" as const })),
      }));

      await ask(service, { piiRedactionLevel: "STRICT", entities: ["PERSON"] });

      expect(requests[0]!.entities).toEqual(["PERSON"]);
    });

    it("counts a refused call as an error", async () => {
      const refusal = new LangevalsPiiDetectionError("the model broke");
      const { metrics, service } = setup(async () => {
        throw refusal;
      });

      await expect(ask(service, { piiRedactionLevel: "STRICT" })).resolves.toMatchObject({
        kind: "failed",
        reason: "error",
        error: refusal,
      });
      expect(metrics.finished).toEqual(["error"]);
      expect(metrics.observed).toBe(1);
    });
  });

  describe("when asked whether the model is configured", () => {
    /** @scenario "Whether the model is configured is asked once" */
    it("asks once with an empty batch and remembers the answer", async () => {
      const { requests, service } = setup(async () => ({ kind: "not_configured" }));

      expect(await service.isConfigured()).toBe(false);
      expect(await service.isConfigured()).toBe(false);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.texts).toEqual([]);
    });

    /** @scenario "Whether the model is configured is asked once" */
    it("asks again after an answer failed", async () => {
      let calls = 0;
      const { service } = setup(async () => {
        calls += 1;
        if (calls === 1) throw new Error("model not ready");
        return { kind: "detected", results: [] };
      });

      await expect(service.isConfigured()).rejects.toThrow("model not ready");
      expect(await service.isConfigured()).toBe(true);
    });
  });
});
