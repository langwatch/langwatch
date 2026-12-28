import { once } from "node:events";

import {
  createSsrfUrlValidator,
  type EgressTlsPolicy,
  fetchValidatedDestination,
  type SsrfUrlValidator,
} from "@langwatch/egress";
import { createLogger } from "@langwatch/observability";

import type {
  EvaluationMediaLinkChannel,
  EvaluationMediaLinkRead,
} from "../evaluation-media-link.channel.ts";

const logger = createLogger("langwatch:evaluation:media-link");

/** How long a judge waits for a public address, headers and body together. */
const MEDIA_LINK_TIMEOUT_MS = 20_000;

/** The address fence a deployment holds a judge's file reads to. */
type EvaluationMediaEgressPolicy = Readonly<{
  blockLocal: boolean;
  allowedHosts: readonly string[];
  verifyTls: boolean;
}>;

/**
 * The address belongs to whoever wrote the trace, so its answer is never trusted: every hop is
 * fenced, a declared size is refused unread and the body is cut at the limit.
 */
export class HttpEvaluationMediaLinkChannel implements EvaluationMediaLinkChannel {
  private constructor(
    private readonly validate: SsrfUrlValidator,
    private readonly tls: EgressTlsPolicy,
    private readonly timeoutMs: number,
  ) {}

  static create({
    policy,
    validate,
    timeoutMs = MEDIA_LINK_TIMEOUT_MS,
  }: {
    policy: EvaluationMediaEgressPolicy;
    /** Checks each address and hop; the policy's own fence unless a test stands in for it. */
    validate?: SsrfUrlValidator;
    timeoutMs?: number;
  }): HttpEvaluationMediaLinkChannel {
    const { blockLocal, allowedHosts, verifyTls } = policy;
    return new HttpEvaluationMediaLinkChannel(
      validate ?? createSsrfUrlValidator({ blockLocal, allowedHosts: [...allowedHosts] }),
      { rejectUnauthorized: verifyTls },
      timeoutMs,
    );
  }

  async read({
    url,
    maxBytes,
    signal,
  }: {
    url: string;
    maxBytes: number;
    signal?: AbortSignal | undefined;
  }): Promise<EvaluationMediaLinkRead> {
    signal?.throwIfAborted();
    const finished = new AbortController();
    const stops = [finished.signal, AbortSignal.timeout(this.timeoutMs)];
    const stop = AbortSignal.any(signal ? [...stops, signal] : stops);
    // The address lookup takes no signal, so a slow one is left behind once the time is up.
    const validate: SsrfUrlValidator = (address, options) =>
      beforeStop({ work: () => this.validate(address, options), stop });
    try {
      const response = await fetchValidatedDestination(
        await validate(url),
        {
          method: "GET",
          signal: stop,
          followRedirects: true,
          revalidate: validate,
        },
        this.tls,
      );
      if (!response.ok || !response.body) return { kind: "not_available" };
      if (Number(response.headers.get("content-length")) > maxBytes) return { kind: "too_large" };
      const bytes = await readUpTo({ body: response.body, maxBytes });
      const mediaType = response.headers.get("content-type") ?? "application/octet-stream";
      return bytes.kind === "read" ? { kind: "read", mediaType, bytes: bytes.bytes } : bytes;
    } catch (error) {
      if (signal?.aborted) throw error;
      // The address can carry a customer's token, so the log names the failure and not the address.
      logger.info(
        { error: error instanceof Error ? error.name : "unknown" },
        "A judge's file could not be read from its address",
      );
      return { kind: "not_available" };
    } finally {
      // Drops whatever of the body was left unread, so the connection does not keep receiving it.
      finished.abort();
    }
  }
}

/** The work's answer, or the signal's own reason once it aborts, whichever is first. */
function beforeStop<T>({ work, stop }: { work: () => Promise<T>; stop: AbortSignal }): Promise<T> {
  stop.throwIfAborted();
  const stopped = once(stop, "abort").then((): never => {
    throw stop.reason;
  });
  return Promise.race([work(), stopped]);
}

async function readUpTo({
  body,
  maxBytes,
}: {
  body: AsyncIterable<Uint8Array>;
  maxBytes: number;
}): Promise<{ kind: "read"; bytes: Uint8Array } | { kind: "too_large" }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) return { kind: "too_large" };
    chunks.push(chunk);
  }
  return { kind: "read", bytes: Buffer.concat(chunks) };
}
