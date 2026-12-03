import { type PiiModelChannel, PiiRedactionModelError } from "../channels/pii-model.channel.ts";
import { clearingOfAnswer, piiModelEntitiesFor } from "../rules/pii-analysis.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";

/** One batch for `clear`, as the redaction pass hands it over. */
type ModelClearInput = {
  texts: readonly string[];
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  /** Per text: a model, provider or tool name, spared name and place findings. */
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  /** The step's own deadline: the call stops with it. */
  signal?: AbortSignal | undefined;
};

type PiiModelExchangeDependencies = {
  channel: PiiModelChannel;
  metrics: Pick<
    PiiAnalysisMetricsOtelService,
    "analysisCalled" | "analysisObserved" | "analysisFinished"
  >;
  timeoutMs: number;
};

/**
 * The HTTP exchange with the PII model: a whole batch (`clearCounting`), one evaluator text
 * (`answerText`) or the pieces of a split text (`answers`). Any refusal throws.
 */
export class PiiModelExchangeService {
  static create(input: PiiModelExchangeDependencies): PiiModelExchangeService {
    return new PiiModelExchangeService(input);
  }

  #configured: Promise<boolean> | undefined;

  private constructor(private readonly deps: PiiModelExchangeDependencies) {}

  /** Asked once, with an empty batch that sends nothing; a failed answer is asked again. */
  isConfigured(): Promise<boolean> {
    this.#configured ??= this.deps.channel
      .detect({ texts: [], entities: [], signal: new AbortController().signal })
      .then((outcome) => outcome.kind !== "not_configured")
      .catch((error: unknown) => {
        this.#configured = undefined;
        throw error;
      });
    return this.#configured;
  }

  /**
   * One cleared text per input, or null where the model left it as it was, plus how many
   * findings the model reported across the batch, for the usage line.
   */
  async clearCounting(
    input: ModelClearInput,
  ): Promise<{ cleared: (string | null)[]; findings: number }> {
    if (input.texts.length === 0) return { cleared: [], findings: 0 };

    this.deps.metrics.analysisCalled("pii_redaction_model");
    const startedAt = performance.now();
    const outcome = await this.#detect(input);
    this.deps.metrics.analysisObserved(performance.now() - startedAt);

    if (outcome.kind === "not_configured") throw new Error("the model is not configured");

    let findings = 0;
    const cleared = input.texts.map((text, i) => {
      const result = outcome.results[i];
      if (!result) throw new Error(`the model returned no result for text ${i}`);
      this.deps.metrics.analysisFinished(result.status);
      if (result.status === "error") throw new Error(result.details);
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
   * The model's raw answer for one evaluator text (ADR-211): its findings and its own masked
   * text, looked for with exactly the entities and threshold given. A refusal throws.
   */
  async answerText(input: {
    text: string;
    entities: readonly string[];
    minThreshold: number;
    projectId: string;
    signal?: AbortSignal | undefined;
  }): Promise<{ findings: unknown; anonymized: unknown }> {
    this.deps.metrics.analysisCalled("pii_redaction_model");
    const startedAt = performance.now();
    const outcome = await this.#detect({
      texts: [input.text],
      entities: input.entities,
      minThreshold: input.minThreshold,
      projectId: input.projectId,
      signal: input.signal,
    });
    this.deps.metrics.analysisObserved(performance.now() - startedAt);
    if (outcome.kind === "not_configured") throw new Error("the model is not configured");
    const result = outcome.results[0];
    if (!result) throw new Error("the model returned no result for the evaluator text");
    this.deps.metrics.analysisFinished(result.status);
    if (result.status === "error") throw new Error(result.details);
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
   * The model's raw answer per piece of a split text (ADR-207): its findings and its own masked
   * text, sent as a split call. Aborted by `signal` or at the time cap; any refusal or a missing
   * result throws.
   */
  async answers<Piece>(input: {
    pieces: readonly Piece[];
    textOf: (piece: Piece) => string;
    entities?: readonly string[] | undefined;
    /** An evaluator's threshold (ADR-211); a redaction span keeps the exchange's default. */
    minThreshold?: number | undefined;
    projectId?: string | undefined;
    signal: AbortSignal;
  }): Promise<{ piece: Piece; findings: unknown; anonymized: unknown }[]> {
    this.deps.metrics.analysisCalled("pii_redaction_model");
    const startedAt = performance.now();
    const outcome = await this.#detect({
      texts: input.pieces.map(input.textOf),
      entities: input.entities,
      minThreshold: input.minThreshold,
      projectId: input.projectId,
      signal: input.signal,
      context: "split",
    });
    this.deps.metrics.analysisObserved(performance.now() - startedAt);
    if (outcome.kind === "not_configured") throw new Error("the model is not configured");
    return input.pieces.map((piece, i) => {
      const result = outcome.results[i];
      if (!result) throw new Error(`the model returned no result for split text ${i}`);
      this.deps.metrics.analysisFinished(result.status);
      if (result.status === "error") throw new Error(result.details);
      const response =
        result.status === "processed" && typeof result.raw_response === "object"
          ? (result.raw_response ?? {})
          : {};
      return {
        piece,
        // No list is not an empty one: a whole text then keeps the model's own masked text.
        findings: "results" in response ? response.results : undefined,
        anonymized: "anonymized" in response ? response.anonymized : null,
      };
    });
  }

  async #detect(input: {
    texts: readonly string[];
    entities?: readonly string[] | undefined;
    minThreshold?: number | undefined;
    projectId?: string | undefined;
    signal?: AbortSignal | undefined;
    context?: "single" | "split";
  }) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.deps.timeoutMs);
    const outer = input.signal;
    const abort = () => controller.abort();
    if (outer?.aborted) controller.abort();
    outer?.addEventListener("abort", abort, { once: true });
    const startedAt = performance.now();
    try {
      return await this.deps.channel.detect(
        {
          texts: input.texts,
          entities: piiModelEntitiesFor(input.entities),
          signal: controller.signal,
          ...(input.minThreshold === undefined ? {} : { minThreshold: input.minThreshold }),
          ...(input.projectId ? { projectId: input.projectId } : {}),
        },
        { context: input.context ?? "single" },
      );
    } catch (error) {
      if (error instanceof PiiRedactionModelError) {
        this.deps.metrics.analysisObserved(performance.now() - startedAt);
        this.deps.metrics.analysisFinished("error");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      outer?.removeEventListener("abort", abort);
    }
  }
}

/** How many findings one answer lists; their values are never read here. */
function findingsIn(rawResponse: unknown): number {
  if (typeof rawResponse !== "object" || rawResponse === null) return 0;
  const results = "results" in rawResponse ? rawResponse.results : undefined;
  return Array.isArray(results) ? results.length : 0;
}
