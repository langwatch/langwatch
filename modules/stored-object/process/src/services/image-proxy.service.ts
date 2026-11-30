import {
  safeMediaType,
  sanitizeFilenameSegment,
  STORED_OBJECT_RESPONSE_BASE_HEADERS,
} from "@langwatch/api/rest";
import { createLogger, type Logger } from "@langwatch/observability";
import {
  imageProxySealsInputSchema,
  isReadbackSafe,
  storedObjectUploadSignatureSchema,
  type ImageProxyRequest,
  type ImageProxySealOwner,
  type ImageProxySealsInput,
  type ImageProxyUrls,
  type SignedImageProxyRequest,
} from "@langwatch/stored-object-contract";
import { fromDate, type Instant, nowInstant, Temporal } from "@langwatch/time";

import {
  type ExternalImageChannel,
  ExternalImageTooLargeError,
} from "../channels/external-image.channel.ts";
import type { StoredObjectRateLimitRepository } from "../repositories/stored-object-rate-limit.repository.ts";
import type { StoredObjectUploadSignerService } from "./stored-object-upload-signer.service.ts";

/**
 * Pictures are immutable at their address, so the browser may keep one for a year; private, so no
 * shared cache hands a signed-in caller's picture to anyone else.
 */
const IMAGE_CACHE_CONTROL = "private, max-age=31536000";

/** How long a share page's picture seal holds at most: a reading, not a bookmark. */
const SIGNED_ADDRESS_LIFETIME_MINUTES = 60;

/**
 * Relays a minute per network address and per share, as the share read counts per token and per
 * address. A page shows at most 100 pictures and the share read allows 60 opens a minute.
 */
const SIGNED_RELAY_WINDOW_SECONDS = 60;
const SIGNED_RELAYS_PER_ADDRESS = 300;
const SIGNED_RELAYS_PER_SHARE = 3000;

/** Only a web address is fetched; anything else is never signed. */
const isWebAddress = (url: string): boolean =>
  URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);

/** Every answer carries stored-object's read headers, so relayed bytes cannot run as a page. */
const relayed = (
  body: Uint8Array<ArrayBuffer>,
  status: number,
  headers: Readonly<Record<string, string>>,
): Response =>
  new Response(body, { status, headers: { ...STORED_OBJECT_RESPONSE_BASE_HEADERS, ...headers } });

const refusal = (status: number, error: string): Response =>
  relayed(new TextEncoder().encode(JSON.stringify({ error })), status, {
    "Content-Type": "application/json",
  });

/** The bare media type, with the upstream's `; charset=...` parameters dropped. */
const mediaTypeOf = (contentType: string): string =>
  (contentType.split(";")[0] ?? "").trim().toLowerCase();

/** The requested URL's last path segment, as a header-safe filename. */
const proxiedFilename = (requestedUrl: string): string => {
  const segments = requestedUrl.split("?")[0]?.split("/") ?? [];
  return sanitizeFilenameSegment(segments[segments.length - 1] ?? "") || "image";
};

/** The host a requested address names, or `none`; the path and query may carry a secret. */
const loggedHostOf = (requestedUrl: string | undefined): string =>
  requestedUrl && URL.canParse(requestedUrl) ? new URL(requestedUrl).hostname : "none";

/** `GET /api/image-proxy` and `/signed`, answering each outcome with main's status and body. */
export class ImageProxyService {
  readonly #images: ExternalImageChannel;
  readonly #signer: StoredObjectUploadSignerService;
  readonly #rateLimits: StoredObjectRateLimitRepository;
  readonly #now: () => Instant;
  readonly #logger: Pick<Logger, "info" | "warn">;

  private constructor(parts: {
    images: ExternalImageChannel;
    signer: StoredObjectUploadSignerService;
    rateLimits: StoredObjectRateLimitRepository;
    now: () => Instant;
    logger: Pick<Logger, "info" | "warn">;
  }) {
    this.#images = parts.images;
    this.#signer = parts.signer;
    this.#rateLimits = parts.rateLimits;
    this.#now = parts.now;
    this.#logger = parts.logger;
  }

  static create({
    images,
    signer,
    rateLimits,
    now = nowInstant,
    logger = createLogger("langwatch:stored-object:image-proxy"),
  }: {
    images: ExternalImageChannel;
    signer: StoredObjectUploadSignerService;
    rateLimits: StoredObjectRateLimitRepository;
    now?: () => Instant;
    logger?: Pick<Logger, "info" | "warn">;
  }): ImageProxyService {
    return new ImageProxyService({ images, signer, rateLimits, now, logger });
  }

  /**
   * A seal per web address, lapsing an hour from now or when the link does, whichever is first.
   * One that would outgrow the signature's ceiling is left unsealed rather than answer 400.
   */
  sealsFor(input: ImageProxySealsInput): ImageProxyUrls {
    const { shareId, projectId, notAfter, urls } = imageProxySealsInputSchema.parse(input);
    const now = this.#now();
    const hourOut = now.add({ minutes: SIGNED_ADDRESS_LIFETIME_MINUTES });
    const linkEnd = notAfter ? fromDate(notAfter) : hourOut;
    const expiresAt = Temporal.Instant.compare(linkEnd, hourOut) < 0 ? linkEnd : hourOut;
    if (Temporal.Instant.compare(expiresAt, now) <= 0) return {};
    const sealed: Record<string, string> = {};
    for (const url of urls.filter(isWebAddress)) {
      const sig = this.#signer.imageProxySealFor({ url, shareId, projectId, expiresAt });
      if (storedObjectUploadSignatureSchema.validate(sig)) sealed[url] = sig;
    }

    return sealed;
  }

  /** The link and project a seal names, so share can ask whether that link is still live. */
  openSeal({ sig }: SignedImageProxyRequest): ImageProxySealOwner {
    const { shareId, projectId } = this.#signer.openImageProxy({
      signature: sig,
      now: this.#now(),
    });

    return { shareId, projectId };
  }

  /** The picture a seal names, once it opens, holds and counts. Share asks liveness first. */
  async proxySigned({
    sig,
    callerAddress,
  }: SignedImageProxyRequest & { callerAddress: string | null }): Promise<Response> {
    const { url, shareId } = this.#signer.openImageProxy({ signature: sig, now: this.#now() });
    const limit = (key: string, requests: number) =>
      this.#rateLimits.check(key, { requests, seconds: SIGNED_RELAY_WINDOW_SECONDS });
    const decisions = await Promise.all([
      limit(`image-proxy:share:${shareId}`, SIGNED_RELAYS_PER_SHARE),
      ...(callerAddress
        ? [limit(`image-proxy:address:${callerAddress}`, SIGNED_RELAYS_PER_ADDRESS)]
        : []),
    ]);
    const refused = decisions.find((decision) => !decision.allowed);
    if (refused) {
      return relayed(
        new TextEncoder().encode(JSON.stringify({ error: "Too many requests" })),
        429,
        {
          "Content-Type": "application/json",
          "Retry-After": String(refused.retryAfterSeconds ?? SIGNED_RELAY_WINDOW_SECONDS),
        },
      );
    }

    return this.proxy({ url });
  }

  /** One log line per request, naming only the host the picture was asked of. */
  async proxy({ url }: ImageProxyRequest): Promise<Response> {
    const answer = await this.#answer(url);
    const host = loggedHostOf(url);
    if (answer.ok)
      this.#logger.info({ host, status: answer.status }, "Image proxy relayed a picture");
    else this.#logger.warn({ host, status: answer.status }, "Image proxy refused a picture");

    return answer;
  }

  async #answer(url: string | undefined): Promise<Response> {
    if (!url) return refusal(400, "Missing url");

    try {
      const response = await this.#images.fetch(url);
      if (!response.ok) {
        return refusal(response.status, `Failed to fetch image: ${response.statusText}`);
      }

      const contentType = response.contentType;
      if (!contentType?.startsWith("image/")) {
        return refusal(400, "URL does not point to an image");
      }

      return relayed(await response.bytes(), 200, {
        "Content-Type": safeMediaType({
          mediaType: mediaTypeOf(contentType),
          readbackSafe: isReadbackSafe,
        }),
        "Content-Disposition": `inline; filename="${proxiedFilename(url)}"`,
        "Cache-Control": IMAGE_CACHE_CONTROL,
      });
    } catch (error) {
      if (error instanceof ExternalImageTooLargeError) return refusal(413, "Image is too large");

      return refusal(500, "Failed to fetch image");
    }
  }
}
