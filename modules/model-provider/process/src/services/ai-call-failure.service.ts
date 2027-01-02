import { HandledError } from "@langwatch/handled-error";
import {
  AiCallFailedError,
  AiContentFilteredError,
  type ModelRole,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { APICallError, RetryError } from "ai";
import { z } from "zod";

const logger = createLogger("langwatch:modelProviders:aiCall");

const bareErrorBodySchema = z
  .string()
  .transform((text, context): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      context.addIssue("not JSON");
      return z.NEVER;
    }
  })
  .pipe(z.object({ message: z.string().trim().min(1), error: z.undefined().optional() }));

/** Refusals that carry their own remediation copy, so they pass through unwrapped. */
const PASS_THROUGH_CODES: ReadonlySet<string> = new Set([
  "model_execution_unavailable",
  "model_input_unsupported",
  "model_not_configured",
  "model_provider_disabled",
  "model_provider_unavailable",
]);

/**
 * Whether another attempt could succeed. A provider's own refusal (a 4xx such as a bad key or
 * an unsupported parameter) answers the same every time; anything else may be a blip.
 */
function isRetryableAiFailure(error: unknown): boolean {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) return cause.isRetryable;

  return true;
}

/** The mark our engine and gateway put on an answer they wrote themselves (`pkg/herr/http.go`). */
const HANDLED_ERROR_HEADER = "x-langwatch-handled-error";

/** Whether the answer is our own engine's or gateway's, not the provider's. */
function isOwnAnswer(answer: APICallError): boolean {
  return Object.keys(answer.responseHeaders ?? {}).some(
    (name) => name.toLowerCase() === HANDLED_ERROR_HEADER,
  );
}

/** The HTTP status the provider answered; none when no answer came, or the answer is our own. */
function readProviderStatus(error: unknown): { providerStatus?: number } {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(cause) || cause.statusCode === undefined) return {};
  if (isOwnAnswer(cause)) return {};
  return { providerStatus: cause.statusCode };
}

/**
 * The provider's own words. The SDK reads only `error.message`; Bedrock and Mistral answer
 * `{"message": ...}`, which it reports as the bare HTTP status text.
 */
function readFailureMessage(error: unknown): string {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    const body = bareErrorBodySchema.safeParse(cause.responseBody);
    if (body.success) return body.data.message;
  }
  return error instanceof Error ? error.message : String(error);
}

const filterVerdictsSchema = z.object({
  error: z.object({
    innererror: z.object({
      content_filter_result: z.record(z.string(), z.unknown()),
    }),
  }),
});

const firedFilterSchema = z.union([
  z.object({ filtered: z.literal(true) }),
  z.object({ detected: z.literal(true) }),
]);

/** The filters a refusal is logged as naming; any other name in the answer is free text. */
const FILTER_NAMES: ReadonlySet<string> = new Set([
  "custom_blocklists",
  "hate",
  "indirect_attack",
  "jailbreak",
  "personally_identifiable_information",
  "profanity",
  "protected_material_code",
  "protected_material_text",
  "self_harm",
  "sexual",
  "task_adherence",
  "violence",
]);

/** The names of the filters that fired, never the body: it is the provider's free text. */
function firedFiltersOf(body: string): string[] {
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch {
    return [];
  }
  const verdicts = filterVerdictsSchema.safeParse(answer);
  if (!verdicts.success) return [];
  return Object.entries(verdicts.data.error.innererror.content_filter_result)
    .filter(([name, verdict]) => FILTER_NAMES.has(name) && firedFilterSchema.validate(verdict))
    .map(([name]) => name);
}

/** Whether the provider's content filter refused the input: Azure answers 400 `content_filter`. */
function readContentFilterRefusal(
  error: unknown,
): { filtered: true; filters: string[] } | { filtered: false } {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(cause) || cause.statusCode !== 400) return { filtered: false };
  const body = cause.responseBody ?? "";

  return /"code"\s*:\s*"content_filter"/.test(body)
    ? { filtered: true, filters: firedFiltersOf(body) }
    : { filtered: false };
}

export class AiCallFailureService {
  static create(): AiCallFailureService {
    return new AiCallFailureService();
  }

  private constructor() {}

  /**
   * Rethrows an unnamed AI-call failure as a typed `AiCallFailedError` carrying the feature
   * context, the model that ran when the caller knows it, and the wrapped cause. Configuration
   * refusals pass through with their own copy.
   */
  async wrapAiCall<T>(
    feature: { key: string; role: ModelRole; displayName: string; model?: string },
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (HandledError.isHandled(err) && PASS_THROUGH_CODES.has(err.code)) {
        throw err;
      }

      const ranModel = feature.model === undefined ? {} : { model: feature.model };
      const message = readFailureMessage(err);
      const refusal = readContentFilterRefusal(err);
      if (refusal.filtered) {
        logger.warn(
          { featureKey: feature.key, role: feature.role, ...ranModel, filters: refusal.filters },
          "AI call filtered",
        );
        throw new AiContentFilteredError({
          featureKey: feature.key,
          role: feature.role,
          featureDisplayName: feature.displayName,
          ...ranModel,
        });
      }
      const retryable = isRetryableAiFailure(err);
      // The logger keeps the facts of an AI SDK error and drops what was asked and answered.
      logger.error(
        { featureKey: feature.key, role: feature.role, ...ranModel, retryable, err },
        "AI call failed",
      );
      // Truncate: `originalErrorMessage` still travels on the legacy tRPC
      // `data.cause` sidecar until that block is retired.
      const firstLine = message.split("\n")[0]!.slice(0, 200);

      throw new AiCallFailedError({
        featureKey: feature.key,
        role: feature.role,
        featureDisplayName: feature.displayName,
        originalErrorMessage: firstLine,
        retryable,
        ...ranModel,
        ...readProviderStatus(err),
        // Only a handled cause carries a code worth keeping; a raw one is already logged above.
        ...(HandledError.isHandled(err) ? { reasons: [err] } : {}),
      });
    }
  }
}
