import { STRICT_PII_ENTITIES } from "@langwatch/redaction";
import { describe, expect, it } from "vitest";

import {
  type PiiModelChannel,
  PiiRedactionModelError,
  type PiiRedactionModelOutcome,
  type PiiRedactionModelRequest,
} from "../../channels/pii-model.channel.ts";
import type { ModelCallContext } from "../../rules/pii-redaction-model.rules.ts";
import type {
  PiiAnalysisMetricsOtelService,
  PiiAnalysisOutcome,
} from "../pii-analysis-metrics-otel.service.ts";
import { PiiModelExchangeService } from "../pii-model-exchange.service.ts";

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

/** The exchange over a channel answering as `answer` says, recording each request and context. */
function setup(answer: (input: PiiRedactionModelRequest) => Promise<PiiRedactionModelOutcome>) {
  const requests: PiiRedactionModelRequest[] = [];
  const contexts: (ModelCallContext | undefined)[] = [];
  const metrics = new RecordingMetrics();
  const channel: PiiModelChannel = {
    detect: (input, options) => {
      requests.push(input);
      contexts.push(options?.context);
      return answer(input);
    },
  };
  const service = PiiModelExchangeService.create({ channel, metrics, timeoutMs: 60_000 });
  return { requests, contexts, metrics, service };
}

/** Two pieces of a split span, asked as one split call. */
function askPieces(service: PiiModelExchangeService) {
  return service.answers({
    pieces: ["Maria van der Berg", "in Utrecht"],
    textOf: (piece) => piece,
    signal: new AbortController().signal,
  });
}

describe("PiiModelExchangeService", () => {
  describe("when the pieces of a split span are asked (ADR-207)", () => {
    /** @scenario "One failed split call fails the whole span and nothing is stored unmasked" */
    it("pairs each piece with the model's findings and masked text, sent as a split call", async () => {
      const { contexts, service } = setup(async () => ({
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

    /** @scenario "One failed split call fails the whole span and nothing is stored unmasked" */
    it("refuses a model that is not configured, a missing result and a failed one", async () => {
      const refusals: [PiiRedactionModelOutcome, string][] = [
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
        const { service } = setup(async () => outcome);
        await expect(askPieces(service)).rejects.toThrow(message);
      }
    });
  });

  describe("when it sends a batch", () => {
    /** @scenario "The analysis request is the one the service expects" */
    it("asks for every strict entity, sends the whole text and normalizes the markers", async () => {
      const tail = "y".repeat(5);
      const long = `hi Ana${" ".repeat(250_000)}${tail}`;
      const { requests, contexts, metrics, service } = setup(async () => ({
        kind: "detected",
        results: [
          {
            status: "processed",
            raw_response: { anonymized: `hi <PERSON>${" ".repeat(250_000)}${tail}` },
          },
          { status: "skipped" },
        ],
      }));

      const { cleared } = await service.clearCounting({
        texts: [long, "nothing"],
        projectId: "project-1",
      });

      expect(cleared).toEqual([`hi [PERSON]${" ".repeat(250_000)}${tail}`, null]);
      expect(requests[0]!.projectId).toBe("project-1");
      expect(requests[0]!.texts[0]).toBe(long);
      expect(requests[0]!.entities).toEqual(STRICT_PII_ENTITIES);
      expect(contexts).toEqual(["single"]);
      expect(metrics.called).toEqual(["pii_redaction_model"]);
      expect(metrics.finished).toEqual(["processed", "skipped"]);
    });

    /** @scenario "The analysis request is the one the service expects" */
    it("sends a custom level's chosen entities instead of the strict list", async () => {
      const { requests, service } = setup(async (input) => ({
        kind: "detected",
        results: input.texts.map(() => ({ status: "skipped" as const })),
      }));

      await service.clearCounting({ texts: [], entities: ["PERSON"] });
      await service.clearCounting({ texts: ["a"], entities: ["PERSON"] });

      expect(requests).toHaveLength(1);
      expect(requests[0]!.entities).toEqual(["PERSON"]);
    });

    it("counts the findings the model reported across the batch", async () => {
      const { service } = setup(async () => ({
        kind: "detected",
        results: [
          {
            status: "processed",
            raw_response: {
              anonymized: "<PERSON> at <PHONE_NUMBER>",
              results: [
                { entity_type: "PERSON", start: 0, end: 3, score: 0.9 },
                { entity_type: "PHONE_NUMBER", start: 7, end: 18, score: 0.9 },
              ],
            },
          },
        ],
      }));

      const answered = await service.clearCounting({ texts: ["Ana at 06123456789"] });

      expect(answered.findings).toBe(2);
    });

    it("counts a refused batch as an error and throws it on", async () => {
      const { metrics, service } = setup(async () => {
        throw new PiiRedactionModelError("the model exploded");
      });

      await expect(service.clearCounting({ texts: ["a"] })).rejects.toBeInstanceOf(
        PiiRedactionModelError,
      );
      expect(metrics.finished).toEqual(["error"]);
      expect(metrics.observed).toBe(1);
    });

    /** @scenario "A batch answered with the wrong number of results is refused" */
    it("refuses an answer with fewer results than texts", async () => {
      const { service } = setup(async () => ({
        kind: "detected",
        results: [{ status: "skipped" }],
      }));

      await expect(service.clearCounting({ texts: ["a", "b"] })).rejects.toThrow(
        "the model returned no result for text 1",
      );
    });

    it("aborts the call when the step's own deadline fires", async () => {
      const { requests, service } = setup(
        (input) =>
          new Promise((_resolve, reject) => {
            input.signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );
      const deadline = new AbortController();

      const clearing = service.clearCounting({ texts: ["a"], signal: deadline.signal });
      deadline.abort();

      await expect(clearing).rejects.toThrow("aborted");
      expect(requests[0]!.signal.aborted).toBe(true);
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

      const { cleared } = await service.clearCounting({
        texts: ["claude-sonnet-4-6", "Jane called"],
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

      const {
        cleared: [cleared],
      } = await service.clearCounting({
        texts: ["claude-sonnet-4-6+12345678901"],
        spareNamesAndPlaces: [true],
      });

      expect(cleared).toBe("claude-sonnet-4-6+[PHONE_NUMBER]");
    });

    /** @scenario "A model name whose findings cannot be placed keeps the full redaction" */
    it("keeps the model's own redaction when no finding positions came back", async () => {
      const { service } = answering([{ anonymized: "<PERSON>-sonnet-4-6" }]);

      const {
        cleared: [cleared],
      } = await service.clearCounting({
        texts: ["claude-sonnet-4-6"],
        spareNamesAndPlaces: [true],
      });

      expect(cleared).toBe("[PERSON]-sonnet-4-6");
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
