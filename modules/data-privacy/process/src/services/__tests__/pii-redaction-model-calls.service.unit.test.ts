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
  readonly called: string[] = [];
  readonly finished: PiiAnalysisOutcome[] = [];
  observed = 0;
  analysisCalled(method: string): void {
    this.called.push(method);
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
  const presidio = {
    detect: (input: PiiDetectionRequest) => {
      requests.push(input);
      return answer(input);
    },
  };
  const service = PiiRedactionModelCallsService.create({ presidio, metrics, timeoutMs: 60_000 });
  return { requests, metrics, service };
}

/** The model's service over a channel that takes split calls, recording each call's context. */
function splittingSetup(answer: (input: PiiDetectionRequest) => Promise<PiiDetectionOutcome>) {
  const contexts: (ModelCallContext | undefined)[] = [];
  const presidio: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: (input, options) => {
      contexts.push(options?.context);
      return answer(input);
    },
  };
  const service = PiiRedactionModelCallsService.create({
    presidio,
    metrics: new RecordingMetrics(),
    timeoutMs: 60_000,
    method: "pii_redaction_model",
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
    /** @scenario "A piece that fails three times sends the whole span to Presidio and nothing is stored unmasked" */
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

    /** @scenario "A piece that fails three times sends the whole span to Presidio and nothing is stored unmasked" */
    it("refuses a channel that takes no split calls, sending nothing", async () => {
      const { requests, service } = setup(async () => ({ kind: "detected", results: [] }));

      await expect(askPieces(service)).rejects.toThrow("the model's channel takes no split calls");
      expect(requests).toHaveLength(0);
    });

    /** @scenario "A piece that fails three times sends the whole span to Presidio and nothing is stored unmasked" */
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
        service.clear({ ...input, texts: ["Ana"], piiRedactionLevel: "ESSENTIAL" }),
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

  describe("when it sends a batch", () => {
    /** @scenario "The analysis request is the one the service expects" */
    it("asks for the level's entities and sends every text whole", async () => {
      const { requests, metrics, service } = setup(async () => ({
        kind: "detected",
        results: [
          { status: "processed", raw_response: { anonymized: "hi <PERSON>" } },
          { status: "skipped" },
        ],
      }));

      const long = `${"a".repeat(260_000)} reach ana@example.com`;
      const cleared = await service.clear({
        texts: ["hi Ana", long],
        piiRedactionLevel: "ESSENTIAL",
        projectId: "project-1",
      });

      expect(cleared).toEqual(["hi [PERSON]", null]);
      expect(requests[0]!.projectId).toBe("project-1");
      expect(requests[0]!.texts).toEqual(["hi Ana", long]);
      expect(requests[0]!.texts[1]).toHaveLength(long.length);
      expect(requests[0]!.entities).toContain("US_SSN");
      expect(requests[0]!.entities).not.toContain("PERSON");
      expect(metrics.called).toEqual(["presidio"]);
      expect(metrics.finished).toEqual(["processed", "skipped"]);
    });

    /** @scenario "The analysis request is the one the service expects" */
    it("sends a custom level's chosen entities instead of the level's list", async () => {
      const { requests, service } = setup(async (input) => ({
        kind: "detected",
        results: input.texts.map(() => ({ status: "skipped" as const })),
      }));

      await service.clear({ texts: [], piiRedactionLevel: "STRICT", entities: ["PERSON"] });
      await service.clear({ texts: ["a"], piiRedactionLevel: "STRICT", entities: ["PERSON"] });

      expect(requests).toHaveLength(1);
      expect(requests[0]!.entities).toEqual(["PERSON"]);
    });

    it("counts a refused batch as an error and throws it on", async () => {
      const { metrics, service } = setup(async () => {
        throw new LangevalsPiiDetectionError("presidio exploded");
      });

      await expect(
        service.clear({ texts: ["a"], piiRedactionLevel: "STRICT" }),
      ).rejects.toBeInstanceOf(LangevalsPiiDetectionError);
      expect(metrics.finished).toEqual(["error"]);
      expect(metrics.observed).toBe(1);
    });
  });

  describe("when a model name is spared name and place findings", () => {
    const PERSON = { entity_type: "PERSON", start: 0, end: 6, score: 0.85 };
    const PHONE = { entity_type: "PHONE_NUMBER", start: 18, end: 29, score: 0.75 };
    const answering = (raw: { anonymized: string; results?: (typeof PERSON)[] }[]) =>
      setup(async () => ({
        kind: "detected",
        results: raw.map((raw_response) => ({ status: "processed" as const, raw_response })),
      }));

    it("sends both texts in one request and drops the name on the flagged text only", async () => {
      const { requests, service } = answering([
        { anonymized: "<PERSON>-sonnet-4-6", results: [PERSON] },
        { anonymized: "<PERSON> called", results: [PERSON] },
      ]);

      const cleared = await service.clear({
        texts: ["claude-sonnet-4-6", "Jane called"],
        piiRedactionLevel: "STRICT",
        spareNamesAndPlaces: [true, false],
      });

      expect(requests).toHaveLength(1);
      expect(cleared).toEqual([null, "[PERSON] called"]);
    });

    /** @scenario "A name found in a model name is dropped while a phone number beside it is redacted" */
    it("replaces only the phone number with its marker", async () => {
      const { service } = answering([
        { anonymized: "<PERSON>-sonnet-4-6+<PHONE_NUMBER>", results: [PERSON, PHONE] },
      ]);

      const [cleared] = await service.clear({
        texts: ["claude-sonnet-4-6+12345678901"],
        piiRedactionLevel: "STRICT",
        spareNamesAndPlaces: [true],
      });

      expect(cleared).toBe("claude-sonnet-4-6+[PHONE_NUMBER]");
    });

    /** @scenario "A model name whose findings cannot be placed keeps the full redaction" */
    it("keeps the analysis service's own redaction when no finding positions came back", async () => {
      const { service } = answering([{ anonymized: "<PERSON>-sonnet-4-6" }]);

      const [cleared] = await service.clear({
        texts: ["claude-sonnet-4-6"],
        piiRedactionLevel: "STRICT",
        spareNamesAndPlaces: [true],
      });

      expect(cleared).toBe("[PERSON]-sonnet-4-6");
    });
  });

  describe("when asked whether the analysis service is configured", () => {
    /** @scenario "Whether the analysis service is configured is asked once" */
    it("asks once with an empty batch and remembers the answer", async () => {
      const { requests, service } = setup(async () => ({ kind: "not_configured" }));

      expect(await service.isConfigured()).toBe(false);
      expect(await service.isConfigured()).toBe(false);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.texts).toEqual([]);
    });

    /** @scenario "Whether the analysis service is configured is asked once" */
    it("asks again after an answer failed", async () => {
      let calls = 0;
      const { service } = setup(async () => {
        calls += 1;
        if (calls === 1) throw new Error("analysis service not ready");
        return { kind: "detected", results: [] };
      });

      await expect(service.isConfigured()).rejects.toThrow("analysis service not ready");
      expect(await service.isConfigured()).toBe(true);
    });
  });
});
