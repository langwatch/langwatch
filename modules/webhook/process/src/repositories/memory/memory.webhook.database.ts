import type { Instant } from "@langwatch/time";
import type {
  WebhookDeliveryOutcome,
  WebhookDestinationKind,
  WebhookSignatureScheme,
} from "@langwatch/webhook-contract";

import type { WebhookRequestAttemptRow } from "../webhook-endpoint.repository.ts";
import { ERASED_ANSWER_ERROR } from "../webhook-retention.repository.ts";

export type MemoryWebhookEndpointRow = {
  id: string;
  organizationId: string;
  destinationKind: WebhookDestinationKind;
  url: string | null;
  sqsQueueUrl: string | null;
  sqsRoleArn: string | null;
  sqsExternalId: string | null;
  sqsAccessKeyId: string | null;
  sqsSecretAccessKeyEncrypted: string | null;
  secretEncrypted: string;
  signatureScheme?: WebhookSignatureScheme | null;
  idempotencyKey?: string | null;
  previousSecretEncrypted: string | null;
  previousSecretExpiresAt: Instant | null;
  enabledEvents: string[];
  status: "ACTIVE" | "DISABLED";
  disabledReason: string | null;
  disabledAt: Instant | null;
  failingSince: Instant | null;
  lastSuccessAt: Instant | null;
  lastFailureAt: Instant | null;
  maxBatchSize: number;
  maxBatchDelayMs: number;
  maxInFlight: number;
  allowSelfSignedCertificate?: boolean;
  archivedAt: Instant | null;
  createdAt: Instant;
  updatedAt: Instant;
};

type MemoryWebhookDeliveryRow = {
  id: string;
  organizationId: string;
  endpointId: string;
  dispatchId: string;
  attempt: number;
  eventCount: number;
  outcome: WebhookDeliveryOutcome;
  responseStatus: number | null;
  latencyMs: number | null;
  error: string | null;
  response: unknown;
  firedAt: Instant;
};

type StoredAnswer = Pick<
  MemoryWebhookDeliveryRow,
  "error" | "response" | "responseStatus" | "firedAt"
>;

function answerOf(row: StoredAnswer): string {
  return JSON.stringify([row.response ?? null, row.error]);
}

/**
 * The rows the webhook repositories share when the module is installed over
 * memory: one endpoint registry and its delivery log, the same pairing a
 * single Postgres database holds them under in production.
 */
export class MemoryWebhookDatabase {
  readonly #endpoints = new Map<string, MemoryWebhookEndpointRow>();
  readonly #deliveries: MemoryWebhookDeliveryRow[] = [];
  readonly #requestDeliveries: WebhookRequestAttemptRow[] = [];
  #deliverySequence = 0;

  private constructor() {}

  static create(): MemoryWebhookDatabase {
    return new MemoryWebhookDatabase();
  }

  endpoints(): MemoryWebhookEndpointRow[] {
    return [...this.#endpoints.values()];
  }

  findEndpoint(id: string): MemoryWebhookEndpointRow | undefined {
    return this.#endpoints.get(id);
  }

  putEndpoint(row: MemoryWebhookEndpointRow): MemoryWebhookEndpointRow {
    this.#endpoints.set(row.id, row);

    return row;
  }

  deliveries(): MemoryWebhookDeliveryRow[] {
    return [...this.#deliveries];
  }

  nextDeliveryId(): string {
    this.#deliverySequence += 1;

    return `webhook_delivery_${this.#deliverySequence}`;
  }

  addDelivery(row: MemoryWebhookDeliveryRow): MemoryWebhookDeliveryRow {
    this.#deliveries.push(row);

    return row;
  }

  requestDeliveries(): WebhookRequestAttemptRow[] {
    return [...this.#requestDeliveries];
  }

  addRequestDelivery(row: WebhookRequestAttemptRow): void {
    this.#requestDeliveries.push(row);
  }

  /** Clears the stored answers whose text names something; answers the count cleared. */
  clearDeliveryAnswers({
    organizationId,
    projectId,
    firedAtFromMs,
    names,
  }: {
    organizationId: string;
    projectId: string;
    firedAtFromMs: number;
    names: (text: string) => boolean;
  }): number {
    const isNamed = (row: StoredAnswer): boolean =>
      row.firedAt.epochMilliseconds >= firedAtFromMs && names(answerOf(row));
    const cleared = [
      ...this.#deliveries.filter((row) => row.organizationId === organizationId && isNamed(row)),
      ...this.#requestDeliveries.filter((row) => row.projectId === projectId && isNamed(row)),
    ];
    for (const row of cleared) {
      row.response = null;
      row.error = row.responseStatus === null ? ERASED_ANSWER_ERROR : `HTTP ${row.responseStatus}`;
    }
    return cleared.length;
  }

  /** Drops delivery rows fired before the cutoff; answers the count removed. */
  pruneDeliveriesBefore(before: Instant): number {
    const keptRequests = this.#requestDeliveries.filter(
      (row) => row.firedAt.epochMilliseconds >= before.epochMilliseconds,
    );
    const removedRequests = this.#requestDeliveries.length - keptRequests.length;
    this.#requestDeliveries.length = 0;
    this.#requestDeliveries.push(...keptRequests);
    const kept = this.#deliveries.filter(
      (row) => row.firedAt.epochMilliseconds >= before.epochMilliseconds,
    );
    const removed = this.#deliveries.length - kept.length;
    this.#deliveries.length = 0;
    this.#deliveries.push(...kept);

    return removed + removedRequests;
  }
}
