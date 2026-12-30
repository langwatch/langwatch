import { convertTo } from "@langwatch/dataset-contract";
import {
  EvaluatorExecutionError,
  EvaluatorInputTooLargeError,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  batchEvaluationResultSchema,
  type BatchEvaluationResult,
  type EvaluatorTypes,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger, markForeignText } from "@langwatch/observability";

import {
  type LangevalsChannel,
  type LangevalsPayloadStaging,
  PayloadTooLargeError,
} from "../../../channels/langevals.channel.ts";
import { toLangevalsContexts } from "../../../rules/langevals-contexts.rules.ts";
import { toLangevalsConversation } from "../../../rules/langevals-conversation.rules.ts";
import type { EvaluationExecutionMetricsService } from "../../execution/services/evaluation-execution-metrics.service.ts";
import type { LangevalsProviderSpendService } from "./langevals-provider-spend.service.ts";
import type { LangevalsRequestCountService } from "./langevals-request-count.service.ts";

const logger = createLogger("langwatch:langevals-http-client");

/** LangEvals not up yet (still booting, or restarting): the queue retries the evaluation. */
const NOT_UP_YET = { httpStatus: 503, retryable: true } as const;
/** What a synchronous caller is told to wait (`Retry-After`) before asking again. */
const NOT_UP_YET_RETRY_AFTER_MS = 5_000;
/** The evaluator service, or the gateway in front of it, gave up waiting: never retried. */
const TIMED_OUT_STATUS = 504;

function throwFetchFailure({
  error,
  url,
  timeoutMs,
  evaluatorType,
  onTooLarge,
}: {
  error: unknown;
  url: string;
  timeoutMs: number;
  evaluatorType: string;
  onTooLarge: () => void;
}): never {
  if (error instanceof PayloadTooLargeError) {
    onTooLarge();
    throw new EvaluatorInputTooLargeError({ meta: { evaluatorType } });
  }

  if (error instanceof Error && error.name === "AbortError") {
    logger.warn({ url, timeoutMs }, "Evaluator request timed out");
    // The address dialled stays in the log line above: `meta` rides the
    // experiment SSE stream to the browser, and it is a deployment's own
    // internal service address.
    throw new EvaluatorExecutionError(`Evaluator timed out after ${timeoutMs}ms`, {
      meta: { evaluatorType, timeoutMs },
    });
  }

  if (error instanceof Error && error.message.includes("fetch failed")) {
    logger.warn({ error, url }, "Evaluator cannot be reached");
    throw new EvaluatorExecutionError("Evaluator cannot be reached", {
      meta: { evaluatorType, retryAfterMs: NOT_UP_YET_RETRY_AFTER_MS },
      ...NOT_UP_YET,
    });
  }

  throw error;
}

/**
 * What the transport needs from the deployment: where the evaluator service
 * lives, how long a call may take and how many times a 5xx other than a 504 is retried.
 */
type LangevalsRuntimeConfig = Readonly<{
  endpoint: string | undefined;
  maxRetries: number;
  timeoutMs: number;
}>;

interface LangevalsEvaluatorInput {
  readonly config: LangevalsRuntimeConfig;
  readonly langevals: LangevalsChannel;
  readonly staging: LangevalsPayloadStaging;
  readonly telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
  /** Where the provider usage an evaluation reports is written; absent writes nothing. */
  readonly spend?: Pick<LangevalsProviderSpendService, "record"> | undefined;
  /** Counts each request sent; absent counts none. */
  readonly requests?: Pick<LangevalsRequestCountService, "sent"> | undefined;
}

/** Runs one installed evaluator over the langevals channel: retry, timeout and result mapping. */
export class LangevalsEvaluatorService {
  static create(input: LangevalsEvaluatorInput): LangevalsEvaluatorService {
    return new LangevalsEvaluatorService(input);
  }

  private readonly config: LangevalsRuntimeConfig;
  private readonly langevals: LangevalsChannel;
  private readonly staging: LangevalsPayloadStaging;
  private readonly telemetry: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
  private readonly spend: Pick<LangevalsProviderSpendService, "record"> | undefined;
  private readonly requests: Pick<LangevalsRequestCountService, "sent"> | undefined;

  private constructor(input: LangevalsEvaluatorInput) {
    this.config = input.config;
    this.langevals = input.langevals;
    this.staging = input.staging;
    this.telemetry = input.telemetry;
    this.spend = input.spend;
    this.requests = input.requests;
  }

  async evaluate(params: LangevalsEvaluateParams): Promise<SingleEvaluationResult> {
    return this.evaluateWithRetry(params, this.config.maxRetries);
  }

  private async evaluateWithRetry(
    params: LangevalsEvaluateParams,
    retriesLeft: number,
  ): Promise<SingleEvaluationResult> {
    const { evaluatorType, data, settings, env, headers, idempotencyKey, signal } = params;
    const url = `${this.config.endpoint}/${evaluatorType}/evaluate`;
    const startTime = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    let response: Response;
    try {
      response = await this.langevals.post({
        url,
        kind: "evaluation",
        staging: this.staging,
        headers: { ...headers, ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
        signal: withCallerSignal({ own: controller.signal, caller: signal }),
        body: evaluationBody({ evaluatorType, data, settings, env }),
        onSend: () => this.requests?.sent({ kind: "evaluation", evaluatorType }),
      });
    } catch (error) {
      throwFetchFailure({
        error,
        url,
        timeoutMs: this.config.timeoutMs,
        evaluatorType,
        onTooLarge: () =>
          this.telemetry?.record({
            evaluatorType,
            status: "skipped",
            durationMs: performance.now() - startTime,
          }),
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const transient = response.status >= 500 && response.status !== TIMED_OUT_STATUS;
      if (transient && retriesLeft > 0 && !signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return this.evaluateWithRetry(params, retriesLeft - 1);
      }

      return this.throwHttpFailure({ response, evaluatorType, startTime });
    }

    const duration = performance.now() - startTime;
    let results: BatchEvaluationResult;
    let raw: unknown;
    try {
      raw = await response.json();
      results = batchEvaluationResultSchema.parse(raw);
    } catch (error) {
      this.telemetry?.record({ evaluatorType, status: "error", durationMs: duration });
      throw new EvaluatorExecutionError("Unexpected response: invalid results", {
        meta: { evaluatorType },
        ...(error instanceof Error ? { reasons: [error] } : {}),
      });
    }

    const result = results[0];
    if (!result) {
      this.telemetry?.record({ evaluatorType, status: "error", durationMs: duration });
      throw new EvaluatorExecutionError("Unexpected response: empty results", {
        meta: { evaluatorType },
      });
    }

    this.telemetry?.record({ evaluatorType, status: result.status, durationMs: duration });
    await this.recordProviderUsage({ params, raw, durationMs: duration });
    return result;
  }

  /** Every result status was billed by the provider, so each one's usage is written. */
  private async recordProviderUsage({
    params,
    raw,
    durationMs,
  }: {
    params: LangevalsEvaluateParams;
    raw: unknown;
    durationMs: number;
  }): Promise<void> {
    if (!this.spend || !params.projectId || !Array.isArray(raw)) return;
    const first: unknown = raw[0];
    if (typeof first !== "object" || first === null || !("usage" in first)) return;
    await this.spend.record({
      usage: first.usage,
      projectId: params.projectId,
      requestType: "evaluation",
      requestKey: params.idempotencyKey ?? generate("evaluation").toString(),
      durationMs,
      onlineEvaluation: params.onlineEvaluation,
    });
  }

  private async throwHttpFailure({
    response,
    evaluatorType,
    startTime,
  }: {
    response: Response;
    evaluatorType: string;
    startTime: number;
  }): Promise<never> {
    const duration = performance.now() - startTime;
    let statusText = response.statusText;
    try {
      statusText = JSON.stringify(await response.json(), undefined, 2);
    } catch {
      // The status text remains the meaningful response summary.
    }

    if (response.status === 413) {
      this.telemetry?.record({ evaluatorType, status: "skipped", durationMs: duration });
      throw new EvaluatorInputTooLargeError({
        meta: { evaluatorType, httpStatus: response.status },
      });
    }

    this.telemetry?.record({ evaluatorType, status: "error", durationMs: duration });
    const timedOut = response.status === TIMED_OUT_STATUS ? "Evaluator timed out: " : "";
    const failure = new EvaluatorExecutionError(`${timedOut}${response.status} ${statusText}`, {
      meta: {
        evaluatorType,
        httpStatus: response.status,
        ...(response.status === 503 ? { retryAfterMs: NOT_UP_YET_RETRY_AFTER_MS } : {}),
      },
      ...(response.status === 503 ? NOT_UP_YET : {}),
    });
    throw markForeignText(failure);
  }
}

const CANONICAL_KEYS: ReadonlySet<string> = new Set([
  "input",
  "output",
  "contexts",
  "expected_contexts",
  "expected_output",
  "conversation",
]);

/** The non-canonical fields the evaluator declares (a comparison's `candidates`), as sent. */
function declaredExtras({
  evaluatorType,
  data,
}: Pick<LangevalsEvaluateParams, "evaluatorType" | "data">): Record<string, unknown> {
  const declared = AVAILABLE_EVALUATORS[evaluatorType as EvaluatorTypes];
  const allowed = new Set([
    ...(declared?.requiredFields ?? []),
    ...(declared?.optionalFields ?? []),
  ]);

  return Object.fromEntries(
    Object.entries(data).filter(([key]) => allowed.has(key) && !CANONICAL_KEYS.has(key)),
  );
}

function evaluationBody({
  evaluatorType,
  data,
  settings,
  env,
}: Pick<LangevalsEvaluateParams, "evaluatorType" | "data" | "settings" | "env">) {
  return {
    data: [
      {
        ...declaredExtras({ evaluatorType, data }),
        input: convertTo(data.input, "string"),
        output: convertTo(data.output, "string"),
        contexts: toLangevalsContexts(data.contexts),
        expected_contexts: toLangevalsContexts(data.expected_contexts),
        expected_output: convertTo(data.expected_output, "string"),
        conversation: toLangevalsConversation(data.conversation),
      },
    ],
    settings: settings ?? {},
    env,
  };
}

function withCallerSignal({
  own,
  caller,
}: {
  own: AbortSignal;
  caller: AbortSignal | undefined;
}): AbortSignal {
  return caller ? AbortSignal.any([own, caller]) : own;
}

export type LangevalsEvaluateParams = Readonly<{
  evaluatorType: string;
  data: Record<string, unknown>;
  settings: Record<string, unknown>;
  env: Record<string, string>;
  /** Headers the model calls need langevals posted with (ADR-203); never part of the body. */
  headers?: Readonly<Record<string, string>>;
  idempotencyKey?: string;
  /** The project whose stored credentials ran the evaluator; its usage is billed there. */
  projectId?: string;
  /** The online evaluation the run is for, which its spend rows name (ADR-275). */
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  /** The caller's cancellation, combined with this client's own timeout. */
  signal?: AbortSignal | undefined;
}>;
