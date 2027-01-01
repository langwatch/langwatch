/**
 * EvaluationsFacade - Entry point for the Evaluations API (Online Evaluations /
 * Guardrails)
 * @example
 */

import { trace, SpanStatusCode, context as otelContext, type Span } from "@opentelemetry/api";

import { buildRequestHeaders } from "@/internal/api/request-headers";
import { langwatchFetch } from "@/internal/http/langwatchFetch";
import type { Logger } from "@/logger";
import { createLangWatchSpan } from "@/observability-sdk/span/implementation";

import { EvaluatorCallError, EvaluatorNotFoundError, EvaluationsApiError } from "./errors";
import { EVALUATE_ACCEPT, settledEvaluateResponse } from "./evaluate-stream";
import type { EvaluationResult, EvaluateOptions, EvaluateRequest, EvaluateResponse } from "./types";

type EvaluationsFacadeConfig = {
  endpoint: string;
  apiKey: string;
  logger: Logger;
};

function toEvaluationResult(responseData: EvaluateResponse): EvaluationResult {
  return {
    status: responseData.status,
    ...(responseData.passed !== null &&
      responseData.passed !== undefined && { passed: responseData.passed }),
    ...(responseData.score !== null &&
      responseData.score !== undefined && { score: responseData.score }),
    ...(responseData.details !== null &&
      responseData.details !== undefined && { details: responseData.details }),
    ...(responseData.label !== null &&
      responseData.label !== undefined && { label: responseData.label }),
    ...(responseData.cost !== null &&
      responseData.cost !== undefined && { cost: responseData.cost }),
  };
}

/**
 * Guardrails whose failed request is recorded as not passed: their text was never checked.
 * The evaluate API applies the same rule: evaluation-guardrail.rules.ts (ADR-213, v4).
 */
const FAIL_CLOSED_GUARDRAILS: ReadonlySet<string> = new Set(["presidio/pii_detection"]);

/** What Node's fetch gives as the cause of a call that ran out of time. */
const TIMEOUT_CAUSES: ReadonlySet<unknown> = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "ETIMEDOUT",
]);

/** Whether the call ran out of time, here or at LangWatch: the text was never judged. */
function isTimeout(error: unknown): boolean {
  if (error instanceof EvaluationsApiError) return [504, 524].includes(error.statusCode);
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError") return true;
  const { cause } = error;
  return cause instanceof Error && "code" in cause && TIMEOUT_CAUSES.has(cause.code);
}

function throwEvaluationFailure({
  error,
  slug,
  asGuardrail,
  langwatchSpan,
  otelSpan,
}: {
  error: unknown;
  slug: string;
  asGuardrail: boolean | undefined;
  langwatchSpan: ReturnType<typeof createLangWatchSpan>;
  otelSpan: Span;
}): never {
  const errorResult: EvaluationResult = {
    status: "error",
    details: error instanceof Error ? error.message : String(error),
  };

  if (asGuardrail) {
    errorResult.passed = !FAIL_CLOSED_GUARDRAILS.has(slug) && !isTimeout(error);
  }

  langwatchSpan.setOutput({
    type: asGuardrail ? "guardrail_result" : "evaluation_result",
    value: errorResult,
  });

  otelSpan.setStatus({
    code: SpanStatusCode.ERROR,
    message: errorResult.details,
  });

  if (error instanceof Error) {
    otelSpan.recordException(error);
  }

  if (
    error instanceof EvaluatorNotFoundError ||
    error instanceof EvaluationsApiError ||
    error instanceof EvaluatorCallError
  ) {
    throw error;
  }

  throw new EvaluatorCallError(slug, error instanceof Error ? error.message : String(error));
}

export class EvaluationsFacade {
  readonly #endpoint: string;
  readonly #apiKey: string;
  readonly #logger: Logger;

  constructor(config: EvaluationsFacadeConfig) {
    this.#endpoint = config.endpoint;
    this.#apiKey = config.apiKey;
    this.#logger = config.logger;
  }

  /**
   * Run an evaluator or guardrail against provided data.
   * @param slug - The evaluator slug (e.g., "presidio/pii_detection", "langevals/llm_boolean")
   * @param options - Evaluation options including data, name, settings, and asGuardrail flag
   */
  evaluate = async (slug: string, options: EvaluateOptions): Promise<EvaluationResult> => {
    const { data, name, settings, asGuardrail, threadId } = options;
    const spanName = name ?? slug;
    const spanType = asGuardrail ? "guardrail" : "evaluation";

    // Get tracer and create a span attached to the current context
    const tracer = trace.getTracer("langwatch-evaluations");

    // Get current trace/span IDs from active context
    const activeSpan = trace.getActiveSpan();
    const traceId = activeSpan ? activeSpan.spanContext().traceId : undefined;
    const parentSpanId = activeSpan ? activeSpan.spanContext().spanId : undefined;

    // Start the evaluation span
    const otelSpan = tracer.startSpan(
      spanName,
      {
        attributes: {
          "langwatch.span.type": spanType,
        },
      },
      otelContext.active(),
    );

    const langwatchSpan = createLangWatchSpan(otelSpan);

    // Set span input
    langwatchSpan.setType(spanType);
    langwatchSpan.setInput({
      data,
      ...(settings && { settings }),
    });

    try {
      // Build request payload
      const requestBody: EvaluateRequest = {
        trace_id: traceId ?? null,
        span_id: parentSpanId ?? null,
        name: name ?? null,
        data,
        settings,
        as_guardrail: asGuardrail,
        ...(threadId !== undefined && { thread_id: threadId }),
      };

      // Call the evaluation API
      const url = `${this.#endpoint}/api/v1/evaluations/${slug}/evaluate`;

      this.#logger.debug(`Calling evaluation API: ${url}`);

      const response = await settledEvaluateResponse(
        await langwatchFetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: EVALUATE_ACCEPT,
            ...buildRequestHeaders({ apiKey: this.#apiKey }),
          },
          body: JSON.stringify(requestBody),
        }),
      );

      if (!response.ok) {
        const errorText = await response.text();

        if (response.status === 404) {
          throw new EvaluatorNotFoundError(slug);
        }

        throw new EvaluationsApiError(
          `Evaluation API returned ${response.status}: ${errorText}`,
          response.status,
        );
      }

      const responseData = (await response.json()) as EvaluateResponse;

      // Map response to result
      const result = toEvaluationResult(responseData);

      // Update span with output
      langwatchSpan.setOutput({
        type: asGuardrail ? "guardrail_result" : "evaluation_result",
        value: result,
      });

      // Set span status based on result
      if (result.status === "error") {
        otelSpan.setStatus({
          code: SpanStatusCode.ERROR,
          message: result.details ?? "Evaluation failed",
        });
      } else {
        otelSpan.setStatus({ code: SpanStatusCode.OK });
      }

      return result;
    } catch (error) {
      throwEvaluationFailure({ error, slug, asGuardrail, langwatchSpan, otelSpan });
    } finally {
      // Always end the span
      otelSpan.end();
    }
  };
}
