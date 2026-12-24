/**
 * The local backend's upload URL, every backend's read URL and the image proxy's share
 * addresses: claims sealed by the module's seal repository (AES-256-GCM live, whose seal is
 * its own signature). ADR-158 §4.
 */
import { UnauthorizedError } from "@langwatch/api/rest";
import {
  DirectUploadUnavailableError,
  UploadExpiredError,
  UploadTokenInvalidError,
} from "@langwatch/stored-object-contract";
import { type Instant, Temporal, toDate } from "@langwatch/time";
import { z } from "zod";

import type { StoredObjectSealRepository } from "../repositories/stored-object-seal.repository.ts";

const sealedUploadSchema = z
  .object({
    projectId: z.string().min(1),
    objectId: z.string().min(1),
    byteLength: z.number().int().nonnegative().safe(),
    mediaType: z.string().min(1),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
type SealedUpload = z.infer<typeof sealedUploadSchema>;

// `kind` keeps a read seal from opening as an upload, and an upload seal from opening as a read.
const sealedReadSchema = z
  .object({
    kind: z.literal("read"),
    projectId: z.string().min(1),
    objectId: z.string().min(1),
    filename: z.string().optional(),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
type SealedRead = z.infer<typeof sealedReadSchema>;

/** One outside picture a share's viewer may load through the image proxy, until it lapses. */
const sealedImageProxySchema = z
  .object({
    kind: z.literal("image-proxy"),
    url: z.string().min(1),
    shareId: z.string().min(1),
    projectId: z.string().min(1),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
type SealedImageProxy = z.infer<typeof sealedImageProxySchema>;

export class StoredObjectUploadSignerService {
  static create(input: {
    seals: StoredObjectSealRepository;
    publicBaseUrl: string | undefined;
  }): StoredObjectUploadSignerService {
    return new StoredObjectUploadSignerService(input.seals, input.publicBaseUrl);
  }

  private constructor(
    private readonly seals: StoredObjectSealRepository,
    private readonly publicBaseUrl: string | undefined,
  ) {}

  /** The URL a client PUTs a local upload to; refuses where the deployment names no origin. */
  urlFor(input: {
    projectId: string;
    objectId: string;
    byteLength: number;
    mediaType: string;
    expiresAt: Instant;
  }): string {
    const origin = this.publicOrigin();
    const seal = this.seals.seal(
      JSON.stringify({ ...input, expiresAt: toDate(input.expiresAt).toISOString() }),
    );
    const url = new URL(
      `/api/stored-objects/uploads/${encodeURIComponent(input.objectId)}/content`,
      origin,
    );
    url.searchParams.set("sig", seal);

    return url.toString();
  }

  /** The origin clients send through-process uploads to; refuses where none is named. */
  publicOrigin(): string {
    if (this.publicBaseUrl === undefined) throw new DirectUploadUnavailableError();

    return this.publicBaseUrl;
  }

  /** The claims, once the seal opens, names this object and has not lapsed. */
  open(input: { objectId: string; signature: string; now: Instant }): SealedUpload {
    const claims = this.claimsOf(input.signature);
    if (claims.objectId !== input.objectId) throw new UploadTokenInvalidError();

    const expiresAt = Temporal.Instant.from(claims.expiresAt);
    if (Temporal.Instant.compare(expiresAt, input.now) <= 0) throw new UploadExpiredError();

    return claims;
  }

  /** The same-origin path a browser GETs one object's bytes from, on every backend. */
  readPathFor(input: {
    projectId: string;
    objectId: string;
    filename?: string | undefined;
    expiresAt: Instant;
  }): string {
    const seal = this.seals.seal(
      JSON.stringify({
        kind: "read",
        projectId: input.projectId,
        objectId: input.objectId,
        ...(input.filename ? { filename: input.filename } : {}),
        expiresAt: toDate(input.expiresAt).toISOString(),
      }),
    );
    const query = new URLSearchParams({ sig: seal });

    return `/api/stored-objects/${encodeURIComponent(input.objectId)}/content?${query.toString()}`;
  }

  /** A read seal that opens, names this object and has not lapsed; anything else is a 401. */
  openRead(input: { objectId: string; signature: string; now: Instant }): SealedRead {
    const claims = this.readClaimsOf(input.signature);
    if (claims.objectId !== input.objectId) throw new UnauthorizedError("unauthenticated");

    const expiresAt = Temporal.Instant.from(claims.expiresAt);
    if (Temporal.Instant.compare(expiresAt, input.now) <= 0) {
      throw new UnauthorizedError("unauthenticated");
    }

    return claims;
  }

  /** The seal a browser with no session loads one outside picture of a share with. */
  imageProxySealFor(input: {
    url: string;
    shareId: string;
    projectId: string;
    expiresAt: Instant;
  }): string {
    return this.seals.seal(
      JSON.stringify({
        kind: "image-proxy",
        url: input.url,
        shareId: input.shareId,
        projectId: input.projectId,
        expiresAt: toDate(input.expiresAt).toISOString(),
      }),
    );
  }

  /** An image proxy seal that opens and has not lapsed; anything else is a 401. */
  openImageProxy(input: { signature: string; now: Instant }): SealedImageProxy {
    let claims: SealedImageProxy;
    try {
      claims = sealedImageProxySchema.parse(JSON.parse(this.seals.open(input.signature)));
    } catch {
      throw new UnauthorizedError("unauthenticated");
    }
    const expiresAt = Temporal.Instant.from(claims.expiresAt);
    if (Temporal.Instant.compare(expiresAt, input.now) <= 0) {
      throw new UnauthorizedError("unauthenticated");
    }

    return claims;
  }

  private readClaimsOf(signature: string): SealedRead {
    try {
      return sealedReadSchema.parse(JSON.parse(this.seals.open(signature)));
    } catch {
      throw new UnauthorizedError("unauthenticated");
    }
  }

  private claimsOf(signature: string): SealedUpload {
    try {
      return sealedUploadSchema.parse(JSON.parse(this.seals.open(signature)));
    } catch {
      throw new UploadTokenInvalidError();
    }
  }
}
