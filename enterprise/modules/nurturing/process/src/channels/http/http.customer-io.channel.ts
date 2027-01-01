import type {
  CioBatchCall,
  CioEventName,
  CioOrgTraits,
  CioPersonTraits,
} from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";

import {
  CustomerIoCallError,
  CustomerIoChannel,
  type CustomerIoChannelOptions,
} from "../customer-io.channel.ts";

const defaultLogger = createLogger("ee:customer-io-channel");
const EXTERNAL_SERVICE_TIMEOUT_MS = 10_000;
/** Every path the channel calls, so a failure counter can report each at 0 before its first. */
export const CUSTOMER_IO_PATHS = [
  "/identify",
  "/track",
  "/group",
  "/batch",
  "/api/v1/customers",
] as const;
type CustomerIoPath = (typeof CUSTOMER_IO_PATHS)[number];
const REGIONAL_ENDPOINTS: Readonly<{ us: string; eu: string }> = {
  us: "https://cdp.customer.io/v1",
  eu: "https://cdp-eu.customer.io/v1",
};
/** The Track API: only its v1 person update has an update-only mode (`_update`). */
const REGIONAL_TRACK_ENDPOINTS: Readonly<{ us: string; eu: string }> = {
  us: "https://track.customer.io",
  eu: "https://track-eu.customer.io",
};

/**
 * An override (analyticssim, a proxy) takes the Track calls too, under its path less the CDP's
 * `/v1`. A vendor CDP endpoint as override goes to that region's Track host: CDP has no such path.
 */
function trackBaseUrlOf({
  customerIoBaseUrl,
  customerIoRegion,
}: CustomerIoChannelOptions["config"]): string {
  const override = customerIoBaseUrl?.replace(/\/$/, "");
  if (override === REGIONAL_ENDPOINTS.us) return REGIONAL_TRACK_ENDPOINTS.us;
  if (override === REGIONAL_ENDPOINTS.eu) return REGIONAL_TRACK_ENDPOINTS.eu;
  if (override) return override.replace(/\/v1$/, "");
  return customerIoRegion === "us" ? REGIONAL_TRACK_ENDPOINTS.us : REGIONAL_TRACK_ENDPOINTS.eu;
}

export class HttpCustomerIoChannel extends CustomerIoChannel {
  static readonly requires: readonly [] = [];

  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly trackBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly errorReporter: CustomerIoChannelOptions["errorReporter"];
  private readonly logger: NonNullable<CustomerIoChannelOptions["logger"]>;

  private constructor(options: CustomerIoChannelOptions) {
    super();
    this.apiKey = options.config.customerIoApiKey;
    this.baseUrl =
      options.config.customerIoBaseUrl ??
      (options.config.customerIoRegion === "us" ? REGIONAL_ENDPOINTS.us : REGIONAL_ENDPOINTS.eu);
    this.trackBaseUrl = trackBaseUrlOf(options.config);
    this.fetchFn = options.fetchFn ?? fetch;
    this.errorReporter = options.errorReporter;
    this.logger = options.logger ?? defaultLogger;
  }

  static create(options: CustomerIoChannelOptions): HttpCustomerIoChannel {
    return new HttpCustomerIoChannel(options);
  }

  /** Without an API key every post returns unsent. */
  override isEnabled(): boolean {
    return Boolean(this.apiKey);
  }

  identifyUser(input: { userId: string; traits: Partial<CioPersonTraits> }): Promise<void> {
    return this.post("/identify", input);
  }

  trackEvent(input: {
    userId: string;
    event: CioEventName;
    properties?: Record<string, unknown>;
    messageId?: string;
  }): Promise<void> {
    return this.post("/track", input);
  }

  groupUser(input: {
    userId: string;
    groupId: string;
    traits?: Partial<CioOrgTraits>;
  }): Promise<void> {
    return this.post("/group", input);
  }

  batch(calls: CioBatchCall[]): Promise<void> {
    return this.post("/batch", HttpCustomerIoChannel.batchBody(calls));
  }

  /** Rejects when Customer.io did not take the batch; batch only logs that. */
  override batchOrThrow(calls: CioBatchCall[]): Promise<void> {
    return this.postOrThrow("/batch", HttpCustomerIoChannel.batchBody(calls));
  }

  private static batchBody(calls: CioBatchCall[]): { batch: unknown[] } {
    const batchItems = calls.map((call) => {
      switch (call.type) {
        case "identify":
          return { type: "identify", userId: call.userId, traits: call.traits };
        case "track":
          return {
            type: "track",
            userId: call.userId,
            event: call.event,
            properties: call.properties,
            ...(call.messageId ? { messageId: call.messageId } : {}),
          };
        case "group":
          return {
            type: "group",
            userId: call.userId,
            groupId: call.groupId,
            traits: call.traits,
          };
      }
    });
    return { batch: batchItems };
  }

  /**
   * `PUT /api/v1/customers/{id}` with `_update: true`: Customer.io changes a person it holds
   * and creates none (an unknown id is logged). We found no update-only mode in CDP's docs.
   */
  override updatePersonOrThrow({
    userId,
    traits,
  }: {
    userId: string;
    traits: Partial<CioPersonTraits>;
  }): Promise<void> {
    return this.sendOrThrow({
      path: "/api/v1/customers",
      url: `${this.trackBaseUrl}/api/v1/customers/${encodeURIComponent(userId)}`,
      method: "PUT",
      body: { ...traits, _update: true },
      // The sync logs a failure itself, by user id and status, never the response body.
      logsFailure: false,
    });
  }

  /** Rejects when Customer.io did not take the track; trackEvent only logs that. */
  override trackEventOrThrow(input: Parameters<CustomerIoChannel["trackEvent"]>[0]): Promise<void> {
    return this.postOrThrow("/track", input);
  }

  /** A failure is logged and reported, never thrown: most calls are fire-and-forget. */
  private async post(path: CustomerIoPath, body: unknown): Promise<void> {
    await this.postOrThrow(path, body).catch(() => undefined);
  }

  /**
   * Strict mode: without it Customer.io answers 200 for a refused key and drops the call
   * (langwatch/langwatch#10940). Assumed, not checked against real Customer.io: strict answers
   * 401 or 403 for that key, 400 for an invalid call, and takes or refuses a batch whole.
   */
  private postOrThrow(path: CustomerIoPath, body: unknown): Promise<void> {
    return this.sendOrThrow({
      path,
      url: `${this.baseUrl}${path}`,
      method: "POST",
      body,
      strict: true,
    });
  }

  /** Logs and reports a failure, then rejects with it. */
  private async sendOrThrow({
    path,
    url,
    method,
    body,
    logsFailure = true,
    strict = false,
  }: {
    path: CustomerIoPath;
    url: string;
    method: "POST" | "PUT";
    body: unknown;
    logsFailure?: boolean;
    /** Sends `X-Strict-Mode: 1`; the Track API has no such mode. */
    strict?: boolean;
  }): Promise<void> {
    if (!this.apiKey) return;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), EXTERNAL_SERVICE_TIMEOUT_MS);
    let failure: Error | undefined;
    try {
      const response = await this.fetchFn(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          // Private (sk_) and public keys work only as a bearer token; Basic auth would
          // take only the legacy write key. Without strict mode, Customer.io drops a call
          // with a key it does not accept, silently.
          Authorization: `Bearer ${this.apiKey}`,
          ...(strict ? { "X-Strict-Mode": "1" } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      }).catch((cause: unknown) => {
        throw new CustomerIoCallError({ path, cause });
      });
      if (!response.ok) {
        const responseLength =
          typeof response.text === "function"
            ? await response.text().then(
                (text) => text.length,
                () => undefined,
              )
            : undefined;
        failure = new CustomerIoCallError({ path, status: response.status });
        if (logsFailure) {
          this.logger.error(
            { path, status: response.status, responseLength },
            failureMessage(path, response.status),
          );
        }
        this.errorReporter?.capture(failure, { path, status: response.status });
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      if (logsFailure) this.logger.error({ error, path }, `[CIO] <<< ${path} EXCEPTION`);
      this.errorReporter?.capture(failure, { path });
    } finally {
      clearTimeout(timeoutId);
    }
    if (failure) throw failure;
  }
}

function failureMessage(path: CustomerIoPath, status: number): string {
  return status === 401 || status === 403
    ? `[CIO] <<< ${path} FAILED: Customer.io refused the API key (HTTP ${status})`
    : `[CIO] <<< ${path} FAILED: HTTP ${status}`;
}
