import {
  EgressDestinationRefusedError,
  EgressResolutionUnavailableError,
  fetchValidatedDestination,
  RedirectRefusedError,
  type EgressTlsPolicy,
  type SsrfUrlValidator,
} from "@langwatch/egress";
import { DispatchError, parseRetryAfterMs } from "@langwatch/eventing";

import type { HttpWebhookSender } from "../webhook-destination.channel.ts";

/**
 * The one fenced, audited outbound HTTP utility every dispatch shares —
 * never a hand-rolled `fetch`. `validateUrl` has no default here: a package
 * has no environment to draw an address policy from.
 */

/** Total-request timeout — a slowloris receiver cannot pin a worker slot. */
const DEFAULT_TIMEOUT_MS = 10_000;
/**
 * Response bytes read for the caller to interpret or log. Stop here so a hostile
 * receiver cannot stream gigabytes into memory.
 */
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;

/** Per-value and per-count caps on the response headers kept for debugging. */
const RESPONSE_HEADER_VALUE_CHARS = 200;
const RESPONSE_HEADER_MAX_COUNT = 32;

interface HttpDestinationRequest {
  url: string;
  method?: "POST" | "PUT" | "PATCH";
  /** Static headers. Content-Type et al. are the caller's to set. */
  headers?: Record<string, string>;
  /** Serialised request body (JSON, form, …). */
  body?: string;
  timeoutMs?: number;
  /**
   * How many response bytes are read off the wire before the stream is
   * cancelled. Raise it only when the caller genuinely needs to PARSE the body
   * (a truncated body is not valid JSON), and only as far as that payload needs.
   */
  maxResponseBytes?: number;
  /** Short label woven into DispatchError messages (e.g. the automation name). */
  contextLabel: string;
  /**
   * Which addresses this send may reach. Redirects are NOT followed: a hop is an
   * address this policy never judged.
   */
  validateUrl: SsrfUrlValidator;
  /** Whether TLS certificates are verified — the deployment's answer, not this module's. */
  tls: EgressTlsPolicy;
}

export interface HttpDestinationResponse {
  status: number;
  /** Response body, truncated at {@link HttpDestinationRequest.maxResponseBytes}. */
  body: string;
  /** Response headers, truncated per value — debugging context for the delivery log. */
  responseHeaders: Record<string, string>;
  /**
   * Parsed `Retry-After` (ms) when the receiver sent one — a backpressure hint
   * the caller can fold into its retry backoff.
   */
  retryAfterMs?: number;
}

type FenceResponse = Awaited<ReturnType<typeof fetchValidatedDestination>>;

/** Response headers that can carry the receiver's credentials. The delivery
 *  log shows stored headers to every drawer reader, so these are redacted at
 *  capture; the name still appears, which is the debugging signal. */
const SENSITIVE_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2", // RFC 2965: obsolete, but it carries what set-cookie carries
  "cookie",
  "authorization",
  "proxy-authorization",
  "proxy-authenticate",
  "www-authenticate",
]);

function captureResponseHeaders(
  headers: FenceResponse["headers"] | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  let count = 0;
  for (const [name, value] of headers.entries()) {
    if (count >= RESPONSE_HEADER_MAX_COUNT) break;
    out[name] = SENSITIVE_RESPONSE_HEADERS.has(name.toLowerCase())
      ? "[redacted]"
      : value.slice(0, RESPONSE_HEADER_VALUE_CHARS);
    count++;
  }
  return out;
}

/**
 * Reads at most `maxBytes` off the response stream, then cancels it. The
 * cap bounds ALLOCATION: bytes past it are never pulled and the remainder
 * is torn down, not drained; a mid-codepoint cut decodes to a replacement char.
 */
async function readCappedBody({
  body,
  maxBytes,
}: {
  body: FenceResponse["body"];
  maxBytes: number;
}): Promise<string> {
  if (!body) return "";

  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let text = "";
  let received = 0;

  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      const remaining = maxBytes - received;
      const chunk = value.length > remaining ? value.subarray(0, remaining) : value;
      received += chunk.length;
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  } finally {
    // Past the cap (or on a read error) we neither pull nor buffer another byte
    // — cancelling tears the transfer down instead of draining it.
    await reader.cancel().catch(() => undefined);
  }

  return text;
}

/**
 * A fence refusal is a permanent misconfiguration (as is a redirect on the
 * strict path — the endpoint's shape, not a blip); DNS, connection and timeout
 * failures are transient and worth a retry.
 */
const FENCE_REFUSAL =
  /ssrf|blocked|not allowed|private|loopback|metadata|link-local|disallowed|redirects are not followed|too many redirects/i;

/**
 * A typed refusal or resolver outage decides by its type. Any other failure is read by its text
 * with the destination's own host taken out, so a host named `private-hooks` stays retryable.
 */
function isRetryableSendFailure(input: { err: unknown; message: string; url: string }): boolean {
  if (input.err instanceof EgressDestinationRefusedError) return false;
  if (input.err instanceof RedirectRefusedError) return false;
  if (input.err instanceof EgressResolutionUnavailableError) return true;
  return !FENCE_REFUSAL.test(withoutHost({ text: input.message, url: input.url }));
}

function withoutHost({ text, url }: { text: string; url: string }): string {
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  return host ? text.split(host).join("") : text;
}

export async function sendHttpDestination({
  url,
  method = "POST",
  headers,
  body,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  contextLabel,
  validateUrl,
  tls,
}: HttpDestinationRequest): Promise<HttpDestinationResponse> {
  let response: FenceResponse;
  try {
    const validated = await validateUrl(url);
    response = await fetchValidatedDestination(
      validated,
      {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
        // Defence in depth: if the signal is ever dropped, undici still gives up
        // on a stalled receiver instead of waiting out its 300s default.
        headersTimeoutMs: timeoutMs,
        bodyTimeoutMs: timeoutMs,
        followRedirects: false,
      },
      tls,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new DispatchError({
      message: `${contextLabel}: HTTP request failed — ${message}`,
      retryable: isRetryableSendFailure({ err, message, url }),
      cause: err,
    });
  }

  let responseBody: string;
  try {
    responseBody = await readCappedBody({
      body: response.body,
      maxBytes: maxResponseBytes,
    });
  } catch {
    // Body unreadable (stream error, timeout mid-body) — the status still
    // carries the outcome, so the snippet is simply empty.
    responseBody = "";
  }

  return {
    status: response.status,
    body: responseBody,
    responseHeaders: captureResponseHeaders(response.headers),
    retryAfterMs: parseRetryAfterMs(response.headers?.get("retry-after")),
  };
}

/** One send; an endpoint that opted in may present a self-signed certificate. */
export type HttpWebhookRequest = Omit<HttpDestinationRequest, "tls"> & {
  allowSelfSignedCertificate?: boolean;
};

/** The fenced sender: certificates are verified unless the deployment honours an opt-in. */
export class HttpDestinationChannel implements HttpWebhookSender {
  static create(input: { permitsSelfSignedOptIn: boolean }): HttpDestinationChannel {
    return new HttpDestinationChannel(input.permitsSelfSignedOptIn);
  }

  private constructor(private readonly permitsSelfSignedOptIn: boolean) {}

  send({
    allowSelfSignedCertificate = false,
    ...request
  }: HttpWebhookRequest): Promise<HttpDestinationResponse> {
    const acceptsSelfSigned = this.permitsSelfSignedOptIn && allowSelfSignedCertificate;
    return sendHttpDestination({ ...request, tls: { rejectUnauthorized: !acceptsSelfSigned } });
  }
}
