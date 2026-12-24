import { createHash } from "node:crypto";

import { UnauthorizedError } from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  createShareInputSchema,
  PinnedToActiveShareError,
  resolveShareInputSchema,
  revokeShareInputSchema,
  shareProjectScopeSchema,
  shareResourceInputSchema,
  sharedPayloadCacheInputSchema,
  sharePictureAddressesInputSchema,
  ShareLinkExhaustedError,
  ShareLinkExpiredError,
  ShareLinkForbiddenError,
  ShareLinkNotFoundError,
  shareViewerSchema,
  tracePinInputSchema,
  TraceSharingDisabledError,
  type CreateShareInput,
  type ResolveShareInput,
  type RevokeShareInput,
  type ShareLink,
  type ShareProjectScope,
  type ShareResourceInput,
  type SharedPayloadCacheInput,
  type SharePictureAddressesInput,
  type SharePictureRequest,
  type ShareViewer,
  type ShareVisibility,
  type ShareWithProject,
  type TracePinInput,
} from "@langwatch/share-contract";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { fromDate, type Instant, nowInstant, toEpochMs } from "@langwatch/time";

import type { ShareCacheRepository } from "../repositories/share-cache.repository.ts";
import type { ShareRepository } from "../repositories/share.repository.ts";
import { generateShareToken } from "../rules/share-token.rules.ts";
import { SharePersonalProjectService } from "./share-personal-project.service.ts";

const logger = createLogger("langwatch:share-service");
/**
 * The project peer, narrowed to the one answer a mint is refused by. The
 * project module owns the row both trace-sharing switches sit on.
 */
type ShareProjectPeer = Pick<ProjectApi, "findTraceSharingConfig" | "findById">;

/** Stored-object seals, opens and relays a share page's outside pictures; share serves them. */
type SharePicturePeer = Pick<
  StoredObjectApi,
  "sealImageProxyAddresses" | "openImageProxySeal" | "proxySignedImage"
>;

/** Where a share page's viewer loads one outside picture: share's own route. */
const SHARE_PICTURE_PATH = "/api/share/picture";

type ShareServiceOptions = {
  repository: ShareRepository;
  dataRetention: DataRetentionApi;
  permissions: AuthzApi;
  projects: ShareProjectPeer;
  cache: ShareCacheRepository;
  pictures: SharePicturePeer;
};

function compareKeys(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export class ShareService {
  readonly #options: ShareServiceOptions;
  readonly #personalProjects: SharePersonalProjectService;

  static create(options: ShareServiceOptions): ShareService {
    return new ShareService(options);
  }

  private constructor(options: ShareServiceOptions) {
    this.#options = options;
    this.#personalProjects = SharePersonalProjectService.create(options.permissions);
  }

  async listForResource(input: ShareResourceInput): Promise<ShareLink[]> {
    const parsed = shareResourceInputSchema.parse(input);

    return this.#options.repository.findAllByResource(parsed);
  }

  /**
   * Resolve the token capability, re-check authorization, then atomically
   * consume one deduplicated viewing without exceeding the view cap.
   */
  async resolveForViewer(input: ResolveShareInput): Promise<ShareWithProject> {
    const { token, viewer, viewerKey } = resolveShareInputSchema.parse(input);
    const share = await this.#options.repository.findByToken(token);

    if (!share) {
      throw new ShareLinkNotFoundError();
    }

    // Either kill switch makes the link indistinguishable from a bad token, and so does a personal
    // project's rule on who may share out of it.
    if (!ShareService.#isSharingOn(share) || !(await this.#personalProjects.isHonoured(share))) {
      throw new ShareLinkNotFoundError();
    }

    // Audience is checked before expiry so outsiders do not learn link state.
    const audienceOk = await this.#checkAudience(share, viewer);
    if (!audienceOk) {
      throw new ShareLinkForbiddenError();
    }

    if (ShareService.#isExpired(share)) {
      throw new ShareLinkExpiredError();
    }

    // A refresh may reuse the counted viewing that exhausted the link.
    if (viewerKey && (await this.#options.cache.hasViewing({ shareId: share.id, viewerKey }))) {
      return share;
    }

    // The conditional consume remains authoritative under races.
    if (ShareService.#isViewExhausted(share)) {
      throw new ShareLinkExhaustedError();
    }

    const consumed = await this.#options.repository.consumeView({
      id: share.id,
      projectId: share.projectId,
      maxViews: share.maxViews,
    });

    if (!consumed) {
      throw new ShareLinkExhaustedError();
    }

    // Only a counted viewing is remembered.
    if (viewerKey) {
      await this.#options.cache.recordViewing({ shareId: share.id, viewerKey });
    }

    return share;
  }

  async #checkAudience(share: ShareWithProject, viewer: ShareViewer): Promise<boolean> {
    const visibility: ShareVisibility = share.visibility;

    switch (visibility) {
      case "PUBLIC":
        return true;
      case "ORGANIZATION":
        return this.#hasViewerPermission({
          viewer,
          tier: "organization",
          id: share.project.team.organizationId,
          permission: "organization:view",
        });
      case "PROJECT":
        return this.#hasViewerPermission({
          viewer,
          tier: "project",
          id: share.projectId,
          permission: "traces:view",
        });
      default:
        return false;
    }
  }

  async #hasViewerPermission({
    viewer,
    tier,
    id,
    permission,
  }: {
    viewer: ShareViewer;
    tier: "organization" | "project";
    id: string;
    permission: "organization:view" | "traces:view";
  }): Promise<boolean> {
    const parsedViewer = shareViewerSchema.parse(viewer);
    if (parsedViewer.type === "anonymous") {
      return false;
    }

    const decision = await this.#options.permissions.getDecision({
      userId: parsedViewer.id,
      permission,
      scope: { tier, id },
    });

    return decision.permitted;
  }

  /** Mint a renderable link, once a personal project's rule and the kill switches allow it. */
  async createShare(input: CreateShareInput): Promise<ShareLink> {
    const parsed = createShareInputSchema.parse(input);
    await this.#personalProjects.authorizeLink({
      projectId: parsed.projectId,
      userId: parsed.userId ?? null,
    });

    if (parsed.resourceType === "TRACE") {
      const config = await this.#options.projects.findTraceSharingConfig({
        projectId: parsed.projectId,
      });
      const enabled = config?.orgEnabled === true && config.projectEnabled;

      if (!enabled) {
        throw new TraceSharingDisabledError();
      }
    }

    const { expiresAt, ...resource } = parsed;
    const share = await this.#options.repository.create({
      token: generateShareToken(),
      ...resource,
      expiresAt: expiresAt ? fromDate(expiresAt) : null,
    });

    if (parsed.resourceType === "TRACE") {
      try {
        // Idempotent (upsert): keeps the trace pinned while it is shared,
        // without clobbering a pre-existing manual pin.
        await this.#options.dataRetention.autoPin({
          projectId: parsed.projectId,
          traceId: parsed.resourceId,
        });
      } catch (error) {
        logger.warn(
          {
            projectId: parsed.projectId,
            traceId: parsed.resourceId,
            error,
          },
          "Failed to auto-pin trace on share",
        );
        // Roll back the just-created link. Isolate the delete so its failure
        // can't mask the original pin error, and log it — an orphaned live
        // token would otherwise survive silently and stay listable.
        try {
          await this.#options.repository.deleteById({
            id: share.id,
            projectId: parsed.projectId,
          });
        } catch (rollbackError) {
          logger.error(
            {
              projectId: parsed.projectId,
              shareId: share.id,
              rollbackError,
            },
            "Failed to roll back share after auto-pin failure; share record is orphaned",
          );
        }

        throw error;
      }
    }

    return share;
  }

  /** Revoke a single link. Auto-unpins only when it was the trace's last share. */
  async revokeById(input: RevokeShareInput): Promise<void> {
    const { id, projectId } = revokeShareInputSchema.parse(input);
    const share = await this.#options.repository.findById({ id, projectId });

    if (!share) {
      return;
    }

    await this.#options.repository.deleteById({ id, projectId });

    if (share.resourceType === "TRACE") {
      const stillShared = await this.#options.repository.countActiveForResource({
        projectId,
        resourceType: "TRACE",
        resourceId: share.resourceId,
      });

      if (stillShared === 0) {
        // Best-effort: the link is already revoked (the user's intent); a
        // failed unpin only leaves an orphan pin annotation, which is logged.
        try {
          await this.#options.dataRetention.autoUnpin({
            projectId,
            traceId: share.resourceId,
          });
        } catch (error) {
          logger.error(
            { projectId, traceId: share.resourceId, error },
            "Failed to auto-unpin trace after revoking its last share",
          );
        }
      }
    }
  }

  /** Revoke every link for a resource (thread unshare, kill switch fan-out). */
  async unshare(input: ShareResourceInput): Promise<void> {
    const { projectId, resourceType, resourceId } = shareResourceInputSchema.parse(input);

    // Auto-unpin first so a failure leaves the shares intact (consistent with
    // createShare rollback).
    if (resourceType === "TRACE") {
      try {
        await this.#options.dataRetention.autoUnpin({
          projectId,
          traceId: resourceId,
        });
      } catch (error) {
        logger.warn(
          { projectId, traceId: resourceId, error },
          "Failed to auto-unpin trace on unshare",
        );

        throw error;
      }
    }

    await this.#options.repository.deleteByResource({
      projectId,
      resourceType,
      resourceId,
    });
  }

  async countTraceShares(input: ShareProjectScope): Promise<number> {
    const { projectId } = shareProjectScopeSchema.parse(input);
    const ids = await this.#options.repository.findAllIdsByResource({
      projectId,
      resourceType: "TRACE",
    });

    return ids.length;
  }

  async revokeAllTraceShares(projectId: string): Promise<void> {
    // Mirror single `unshare`: drive auto-unpin per trace before deletion so
    // `source=share` pins disappear with their share. Manual pins survive
    // because `autoUnpin` skips traces with a manual pin. Without this loop,
    // disabling trace sharing left orphaned share-sourced pins behind.
    const traceIds = await this.#options.repository.findAllTraceShareResourceIds(projectId);

    for (const traceId of traceIds) {
      try {
        await this.#options.dataRetention.autoUnpin({ projectId, traceId });
      } catch (error) {
        logger.error(
          { projectId, traceId, error },
          "Failed to auto-unpin trace during bulk revoke; continuing with remaining traces",
        );
      }
    }

    await this.#options.repository.deleteAllTraceShares(projectId);
  }

  async unpinTrace(input: TracePinInput): Promise<void> {
    const parsed = tracePinInputSchema.parse(input);
    const activeShares = await this.#options.repository.countActiveForResource({
      ...parsed,
      resourceType: "TRACE",
      resourceId: parsed.traceId,
    });

    if (activeShares > 0) {
      throw new PinnedToActiveShareError();
    }

    await this.#options.dataRetention.unpin(parsed);
  }

  /** A picture address per outside address the page shows, none outliving the link. */
  async getPictureAddresses(input: SharePictureAddressesInput): Promise<Record<string, string>> {
    const { shareId, projectId, urls } = sharePictureAddressesInputSchema.parse(input);
    const share = await this.#liveLink({ id: shareId, projectId });
    if (!share) return {};
    const seals = await this.#options.pictures.sealImageProxyAddresses({
      shareId,
      projectId,
      notAfter: share.expiresAt,
      urls,
    });

    return Object.fromEntries(
      Object.entries(seals).map(([url, sig]) => [
        url,
        `${SHARE_PICTURE_PATH}?${new URLSearchParams({ sig }).toString()}`,
      ]),
    );
  }

  /** `GET /api/share/picture`: the picture a seal names, only while its link is live. */
  async proxyPicture({
    sig,
    callerAddress,
  }: SharePictureRequest & { callerAddress: string | null }): Promise<Response> {
    // Opening counts the ask, so a held seal cannot drive the link read past the limit.
    const { shareId, projectId } = await this.#options.pictures.openImageProxySeal({
      sig,
      callerAddress,
    });
    if (!(await this.#liveLink({ id: shareId, projectId }))) {
      throw new UnauthorizedError("unauthenticated");
    }

    return this.#options.pictures.proxySignedImage({ sig });
  }

  /** The link while it exists and still opens its trace: what a resolve asks, but no view spent. */
  async #liveLink(scope: { id: string; projectId: string }): Promise<ShareWithProject | null> {
    const share = await this.#options.repository.findById(scope);
    if (!share || !ShareService.#isSharingOn(share) || ShareService.#isExpired(share)) return null;
    if (!(await this.#personalProjects.isHonoured(share))) return null;
    // The share page read refuses an archived project's links; its pictures follow it.
    const project = await this.#options.projects.findById(share.projectId);

    return project && !project.archivedAt ? share : null;
  }

  async findCachedPayload(input: SharedPayloadCacheInput): Promise<unknown> {
    const parsed = sharedPayloadCacheInputSchema.parse(input);
    if (await this.#options.cache.isPayloadHeld(parsed.token)) return null;
    const key = ShareService.buildPayloadCacheKey(parsed);

    return this.#options.cache.findPayload(key);
  }

  async cachePayload(input: SharedPayloadCacheInput & { payload: unknown }): Promise<void> {
    const parsed = sharedPayloadCacheInputSchema.parse({
      token: input.token,
      protections: input.protections,
    });
    if (await this.#options.cache.isPayloadHeld(parsed.token)) return;
    const key = ShareService.buildPayloadCacheKey(parsed);

    await this.#options.cache.setPayload(key, input.payload);
  }

  static buildPayloadCacheKey({ token, protections }: SharedPayloadCacheInput): string {
    const fingerprint = createHash("sha256")
      .update(ShareService.#stableStringify(protections))
      .digest("hex")
      .slice(0, 32);

    return `${token}:${fingerprint}`;
  }

  /** A trace link needs both kill switches on; a thread link answers to neither. */
  static #isSharingOn(share: ShareWithProject): boolean {
    if (share.resourceType !== "TRACE") return true;

    return share.project.team.organization.traceSharingEnabled && share.project.traceSharingEnabled;
  }

  static #isExpired(share: Pick<ShareLink, "expiresAt">, now: Instant = nowInstant()): boolean {
    return share.expiresAt != null && toEpochMs(share.expiresAt) <= now.epochMilliseconds;
  }

  static #isViewExhausted(share: { maxViews: number | null; viewCount: number }): boolean {
    return share.maxViews != null && share.viewCount >= share.maxViews;
  }

  static #stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => ShareService.#stableStringify(item)).join(",")}]`;
    }

    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== void 0)
      .toSorted(([left], [right]) => compareKeys(left, right));
    const properties = entries.map(
      ([key, entry]) => `${JSON.stringify(key)}:${ShareService.#stableStringify(entry)}`,
    );

    return `{${properties.join(",")}}`;
  }
}
