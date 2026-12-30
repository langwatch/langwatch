import { DispatchError, isDispatchError } from "@langwatch/eventing";
import { createLogger, markForeignText } from "@langwatch/observability";
import { nowInstant, toDate } from "@langwatch/time";
import type {
  WebhookRequestDelivery,
  WebhookRequestFailureResponse,
  WebhookRequestSource,
  WebhookSendRequest,
  WebhookSendRequestResult,
} from "@langwatch/webhook-contract";

import type {
  WebhookEndpointRepository,
  WebhookRequestAttempt,
} from "../repositories/webhook-endpoint.repository.ts";
import {
  judgeWebhookDelivery,
  type WebhookSendResult,
} from "../rules/webhook-delivery-classification.rules.ts";
import type { WebhookEgressService } from "./webhook-egress.service.ts";

const logger = createLogger("langwatch:webhook-delivery");

/** How much of the failure message the log row keeps. */
const LOG_ERROR_CHARS = 500;
/** How much of the receiver's failure response body the log row keeps. */
const LOG_RESPONSE_CHARS = 4000;

function failureResponseOf(result: WebhookSendResult): WebhookRequestFailureResponse {
  return {
    body: result.body.slice(0, LOG_RESPONSE_CHARS),
    ...(result.responseHeaders ? { headers: result.responseHeaders } : {}),
    ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
  };
}

/**
 * One request to a customer URL per call (ADR-167 step 1): fence, cap, sign, send,
 * classify, and file the attempt in the delivery log. Retry is the caller's outbox.
 */
export class WebhookRequestService {
  private constructor(
    private readonly egress: Pick<WebhookEgressService, "send">,
    private readonly deliveries: Pick<
      WebhookEndpointRepository,
      "recordRequestAttempt" | "findRequestAttempts"
    >,
    private readonly allowInsecureLocal: boolean,
  ) {}

  /** `allowInsecureLocal` is the module's dev switch, as endpoint deliveries read it. */
  static create(input: {
    egress: Pick<WebhookEgressService, "send">;
    deliveries: Pick<WebhookEndpointRepository, "recordRequestAttempt" | "findRequestAttempts">;
    allowInsecureLocal?: boolean;
  }): WebhookRequestService {
    return new WebhookRequestService(
      input.egress,
      input.deliveries,
      input.allowInsecureLocal ?? false,
    );
  }

  async send(request: WebhookSendRequest): Promise<WebhookSendRequestResult> {
    const startedAt = nowInstant().epochMilliseconds;
    // A test fire is the author's check, not a delivery: nothing is filed.
    const record: (attempt: WebhookRequestAttempt) => Promise<void> = request.testFire
      ? async () => undefined
      : (attempt) => this.record(attempt);
    const base = {
      projectId: request.projectId,
      triggerId: request.source.ref,
      dispatchId: request.dispatchId,
    };
    let result: WebhookSendResult | undefined;
    try {
      result = await this.egress.send({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: request.body,
        contentType: request.contentType,
        signingSecrets: request.signingSecrets,
        projectId: request.projectId,
        eventId: request.dispatchId,
        triggerName: request.source.ref,
        contextLabel: request.label,
        testFire: request.testFire,
        allowInsecureLocal: this.allowInsecureLocal,
      });
      const verdict = judgeWebhookDelivery({ result, label: request.label });
      if (!verdict.delivered) {
        const refusal = new DispatchError({
          message: verdict.message,
          customerMessage: verdict.customerMessage,
          retryable: verdict.retryable,
          retryAfterMs: verdict.retryAfterMs,
        });
        throw markForeignText(Object.assign(refusal, { status: result.status }));
      }
      await record({
        ...base,
        outcome: "success",
        responseStatus: result.status,
        latencyMs: nowInstant().epochMilliseconds - startedAt,
        error: null,
        response: null,
      });
      return { status: result.status, dispatchId: result.eventId };
    } catch (error) {
      // The message is built from the response side only; the request never lands here.
      await record({
        ...base,
        outcome: isDispatchError(error) && error.retryable ? "retryable" : "terminal",
        responseStatus: result?.status ?? null,
        latencyMs: nowInstant().epochMilliseconds - startedAt,
        error: (error instanceof Error ? error.message : String(error)).slice(0, LOG_ERROR_CHARS),
        response: result ? failureResponseOf(result) : null,
      });
      throw error;
    }
  }

  async findBySource(input: {
    projectId: string;
    source: WebhookRequestSource;
    limit: number;
  }): Promise<WebhookRequestDelivery[]> {
    const rows = await this.deliveries.findRequestAttempts({
      projectId: input.projectId,
      triggerId: input.source.ref,
      limit: input.limit,
    });
    return rows.map((row) => ({
      id: row.id,
      ref: row.triggerId,
      dispatchId: row.dispatchId,
      responseStatus: row.responseStatus,
      latencyMs: row.latencyMs,
      error: row.error,
      response: row.response,
      outcome: row.outcome,
      firedAt: toDate(row.firedAt),
    }));
  }

  /** Logging is a side effect: a failed write never changes the attempt's answer. */
  private async record(attempt: WebhookRequestAttempt): Promise<void> {
    try {
      await this.deliveries.recordRequestAttempt(attempt);
    } catch (error) {
      logger.warn(
        { projectId: attempt.projectId, triggerId: attempt.triggerId, error },
        "Failed to record webhook delivery attempt — dispatch unaffected",
      );
    }
  }
}
