import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";
import type { BatchEvaluationResult } from "@langwatch/evaluator-contract";
import { markForeignText } from "@langwatch/observability";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { canSplit, type PresidioChannel } from "../channels/presidio.channel.ts";
import { clearingOfAnswer, presidioEntitiesFor } from "../rules/pii-analysis.rules.ts";
import {
  type AttemptVerdict,
  attemptVerdictOf,
  failureOutcomeOf,
  type PieceCallContext,
  withErrorDetail,
} from "../rules/pii-redaction-model.rules.ts";
import type {
  PiiAnalysisMethod,
  PiiAnalysisMetricsOtelService,
} from "./pii-analysis-metrics-otel.service.ts";

/** One batch for `clear`, as the redaction pass hands it over. */
type PresidioClearInput = {
  texts: readonly string[];
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  /** Per text: a model, provider or tool name, spared name and place findings. */
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** A deadline shared with other requests of the same stage, on top of this one's own. */
  signal?: AbortSignal | undefined;
};

type PresidioRedactionDependencies = {
  presidio: PresidioChannel;
  metrics: Pick<
    PiiAnalysisMetricsOtelService,
    "analysisCalled" | "analysisObserved" | "analysisFinished"
  >;
  timeoutMs: number;
  /** The `method` label each call is counted under, and the evaluator label it is timed under. */
  method: PiiAnalysisMethod;
};

/**
 * A batch through langevals' Presidio, reached directly (R5, 2026-10-06): `clearPresidio`.
 * The PII redaction model answers the same exchange, so it runs through a second instance.
 */
export class PresidioRedactionService {
  static create(
    input: Omit<PresidioRedactionDependencies, "method"> & { method?: PiiAnalysisMethod },
  ): PresidioRedactionService {
    return new PresidioRedactionService({ ...input, method: input.method ?? "presidio" });
  }

  #configured: Promise<boolean> | undefined;

  private constructor(private readonly deps: PresidioRedactionDependencies) {}

  /** Whether its channel takes split calls: the model's Lambda channel does (ADR-207). */
  canSplit(): boolean {
    return canSplit(this.deps.presidio);
  }

  /** Asked once, with an empty batch that sends nothing; a failed answer is asked again. */
  isConfigured(): Promise<boolean> {
    this.#configured ??= this.deps.presidio
      .detect({ texts: [], entities: [], signal: new AbortController().signal })
      .then((outcome) => outcome.kind !== "not_configured")
      .catch((error: unknown) => {
        this.#configured = undefined;
        throw error;
      });
    return this.#configured;
  }

  /** One anonymized text per input, or null where Presidio left it as it was. */
  async clear(input: PresidioClearInput): Promise<(string | null)[]> {
    return (await this.clearCounting(input)).cleared;
  }

  /**
   * One try of a single call of pieces, on the call's own context: each piece's findings and masked
   * text, or why not (ADR-207 decisions 15 and 16).
   */
  async answersAttempt<Piece>(input: {
    pieces: readonly Piece[];
    textOf: (piece: Piece) => string;
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    projectId?: string | undefined;
  }): Promise<AnswersAttempt<Piece>> {
    const startedAt = performance.now();
    try {
      this.deps.metrics.analysisCalled(this.deps.method);
      const outcome = await this.#detect({ ...input, texts: input.pieces.map(input.textOf) });
      this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);
      if (outcome.kind === "not_configured") {
        throw new Error("LANGEVALS_ENDPOINT is not set, PII check cannot be performed");
      }
      // A text the model skipped stays as it was, as a single call has always left it.
      const answers = this.#piecesAnswered({ pieces: input.pieces, results: outcome.results }).map(
        (answer, i) =>
          outcome.results[i]?.status === "skipped"
            ? { ...answer, findings: [], anonymized: input.textOf(answer.piece) }
            : answer,
      );
      const durationMs = Math.round(performance.now() - startedAt);
      return { kind: "answered", answers, durationMs };
    } catch (error) {
      const reason = failureOutcomeOf(error);
      return { kind: "failed", reason, verdict: attemptVerdictOf(reason), error };
    }
  }

  /** As `clear`, plus how many findings the service reported across the batch, for a usage log. */
  async clearCounting(
    input: PresidioClearInput,
  ): Promise<{ cleared: (string | null)[]; findings: number }> {
    if (input.texts.length === 0) return { cleared: [], findings: 0 };

    this.deps.metrics.analysisCalled(this.deps.method);
    const startedAt = performance.now();
    const outcome = await this.#detect(input);
    this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);

    if (outcome.kind === "not_configured") {
      throw new Error("LANGEVALS_ENDPOINT is not set, PII check cannot be performed");
    }

    let findings = 0;
    const cleared = input.texts.map((text, i) => {
      const result = outcome.results[i];
      if (!result) {
        throw withErrorDetail({
          error: new Error(`Presidio returned no result for text ${i}`),
          detail: "malformed",
        });
      }
      this.deps.metrics.analysisFinished(result.status, this.deps.method);
      if (result.status === "error") {
        const error = markForeignText(new Error(result.details));
        throw withErrorDetail({ error, detail: "result_error" });
      }
      if (result.status !== "processed") return null;
      findings += findingsIn(result.raw_response);
      const clearing = clearingOfAnswer({
        input: text,
        rawResponse: result.raw_response,
        spareNamesAndPlaces: input.spareNamesAndPlaces?.[i] ?? false,
      });
      return clearing.kind === "redacted" ? clearing.text : null;
    });
    return { cleared, findings };
  }

  /**
   * The service's raw answer for one evaluator text (ADR-213): its findings and its own masked
   * text, looked for with exactly the entities and threshold given. A refusal throws.
   */
  async answerText(input: {
    text: string;
    entities: readonly string[];
    minThreshold: number;
    projectId: string;
    signal?: AbortSignal | undefined;
  }): Promise<{ findings: unknown; anonymized: unknown }> {
    this.deps.metrics.analysisCalled(this.deps.method);
    const startedAt = performance.now();
    const outcome = await this.#detect({
      texts: [input.text],
      piiRedactionLevel: "STRICT",
      entities: input.entities,
      minThreshold: input.minThreshold,
      projectId: input.projectId,
      signal: input.signal,
    });
    this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);
    if (outcome.kind === "not_configured") throw new Error("the model is not configured");
    const result = outcome.results[0];
    if (!result) throw new Error("the model returned no result for the evaluator text");
    this.deps.metrics.analysisFinished(result.status, this.deps.method);
    if (result.status === "error") throw markForeignText(new Error(result.details));
    if (result.status !== "processed") throw new Error("the model skipped the evaluator text");
    const response =
      typeof result.raw_response === "object" && result.raw_response !== null
        ? result.raw_response
        : {};
    return {
      findings: "results" in response ? response.results : undefined,
      anonymized: "anonymized" in response ? response.anonymized : undefined,
    };
  }

  /**
   * The service's raw answer per piece of a cut text (ADR-207): its findings and its own masked
   * text, sent under `context` on the one channel. Aborted by `signal` or at the time cap; any
   * refusal, a missing result or a channel that cannot split throws.
   */
  async answers<Piece>(input: {
    pieces: readonly Piece[];
    textOf: (piece: Piece) => string;
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    /** An evaluator's threshold (ADR-213); a redaction span keeps the exchange's default. */
    minThreshold?: number | undefined;
    projectId?: string | undefined;
    signal: AbortSignal;
    /** Whose piece it is, as the channel names the call. */
    context: PieceCallContext;
    /** The caller may run its calls one at a time, so a channel that cannot split takes them. */
    oneAtATime?: boolean | undefined;
  }): Promise<{ piece: Piece; findings: unknown; anonymized: unknown }[]> {
    const channel = this.deps.presidio;
    if (!canSplit(channel) && !input.oneAtATime) {
      throw new Error("the model's channel takes no split calls");
    }
    this.deps.metrics.analysisCalled(this.deps.method);
    const startedAt = performance.now();
    const outcome = await this.#detect({
      texts: input.pieces.map(input.textOf),
      piiRedactionLevel: input.piiRedactionLevel,
      entities: input.entities,
      minThreshold: input.minThreshold,
      projectId: input.projectId,
      signal: input.signal,
      send: (request) =>
        canSplit(channel)
          ? channel.detect(request, { context: input.context })
          : channel.detect(request),
    });
    this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);
    if (outcome.kind === "not_configured") throw new Error("the model is not configured");
    return this.#piecesAnswered({ pieces: input.pieces, results: outcome.results });
  }

  /** Each piece's raw answer from its result; a refusal or a missing result throws. */
  #piecesAnswered<Piece>({
    pieces,
    results,
  }: {
    pieces: readonly Piece[];
    results: BatchEvaluationResult;
  }): { piece: Piece; findings: unknown; anonymized: unknown }[] {
    return pieces.map((piece, i) => {
      const result = results[i];
      if (!result) {
        throw withErrorDetail({
          error: new Error(`the model returned no result for split text ${i}`),
          detail: "malformed",
        });
      }
      this.deps.metrics.analysisFinished(result.status, this.deps.method);
      if (result.status === "error") {
        const error = markForeignText(new Error(result.details));
        throw withErrorDetail({ error, detail: "result_error" });
      }
      return {
        piece,
        ...pieceAnswerOf(result.status === "processed" ? result.raw_response : undefined),
      };
    });
  }

  /** One whole text's raw answer in one call; a model refusal throws LangevalsPiiDetectionError. */
  async answer(input: {
    text: string;
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    projectId: string;
  }): Promise<{ findings: unknown; anonymized: unknown }> {
    this.deps.metrics.analysisCalled(this.deps.method);
    const startedAt = performance.now();
    const outcome = await this.#detect({ ...input, texts: [input.text] });
    this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);
    if (outcome.kind === "not_configured") {
      throw new LangevalsPiiDetectionError("the model is not configured");
    }
    const result = outcome.results[0];
    if (!result) throw new LangevalsPiiDetectionError("the model returned no result");
    this.deps.metrics.analysisFinished(result.status, this.deps.method);
    if (result.status === "error") {
      throw markForeignText(new LangevalsPiiDetectionError(result.details));
    }
    const response =
      result.status === "processed" && typeof result.raw_response === "object"
        ? (result.raw_response ?? {})
        : {};
    return {
      findings: "results" in response ? response.results : undefined,
      anonymized: "anonymized" in response ? response.anonymized : null,
    };
  }

  async #detect(input: {
    texts: readonly string[];
    piiRedactionLevel: PIIRedactionLevel;
    entities?: readonly string[] | undefined;
    minThreshold?: number | undefined;
    projectId?: string | undefined;
    signal?: AbortSignal | undefined;
    send?: PresidioChannel["detect"];
  }) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.deps.timeoutMs);
    const outer = input.signal;
    const abort = () => controller.abort();
    if (outer?.aborted) controller.abort();
    outer?.addEventListener("abort", abort, { once: true });
    const startedAt = performance.now();
    try {
      const send = input.send ?? ((request) => this.deps.presidio.detect(request));
      return await send({
        texts: input.texts,
        entities: presidioEntitiesFor(input.piiRedactionLevel, input.entities),
        signal: controller.signal,
        ...(input.minThreshold === undefined ? {} : { minThreshold: input.minThreshold }),
        ...(input.projectId ? { projectId: input.projectId } : {}),
      });
    } catch (error) {
      if (error instanceof LangevalsPiiDetectionError) {
        this.deps.metrics.analysisObserved(performance.now() - startedAt, this.deps.method);
        this.deps.metrics.analysisFinished("error", this.deps.method);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      outer?.removeEventListener("abort", abort);
    }
  }
}

/** One piece's findings and masked text. No list is not an empty one: findings stay undefined. */
function pieceAnswerOf(rawResponse: unknown): { findings: unknown; anonymized: unknown } {
  const response = typeof rawResponse === "object" && rawResponse !== null ? rawResponse : {};
  return {
    findings: "results" in response ? response.results : undefined,
    anonymized: "anonymized" in response ? response.anonymized : null,
  };
}

/** How many findings one answer lists; their values are never read here. */
function findingsIn(rawResponse: unknown): number {
  if (typeof rawResponse !== "object" || rawResponse === null) return 0;
  const results = "results" in rawResponse ? rawResponse.results : undefined;
  return Array.isArray(results) ? results.length : 0;
}

/** One try of a single call of pieces: each one's raw answer, or why it failed. */
export type AnswersAttempt<Piece> =
  | Readonly<{
      kind: "answered";
      answers: { piece: Piece; findings: unknown; anonymized: unknown }[];
      durationMs: number;
    }>
  | Readonly<{
      kind: "failed";
      reason: "timeout" | "throttled" | "error";
      verdict: AttemptVerdict;
      error: unknown;
    }>;
