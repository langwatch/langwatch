import { AuthzApi } from "@langwatch/authz-contract";
import {
  DataRetentionApi,
  type PinnedTrace,
  type PinTraceInput,
} from "@langwatch/data-retention-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import {
  ShareApi,
  type ShareApi as ShareApiContract,
  type CreateShareInput,
  type ResolveShareInput,
  type RevokeShareInput,
  type ShareLink,
  type ShareProjectScope,
  type ShareResourceInput,
  type SharedPayloadCacheInput,
  type SharePictureAddressesInput,
  type SharePictureRequest,
  type ShareWithProject,
  type TracePinInput,
} from "@langwatch/share-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";

import {
  buildShareTraceRemovalHoldsPipeline,
  type ShareTraceRemovalHoldsPipeline,
} from "../eventing/share-trace-removal-holds.pipeline.ts";
import {
  buildShareTraceSharingRevocationPipeline,
  type ShareTraceSharingRevocationPipeline,
} from "../eventing/share-trace-sharing-revocation.pipeline.ts";
import { LedgerShareRepository } from "../repositories/ledger/ledger.share.repository.ts";
import type { ShareRepositories } from "../repositories/share.repositories.ts";
import { SharePersonalProjectService } from "../services/share-personal-project.service.ts";
import { ShareRemovedTraceService } from "../services/share-removed-trace.service.ts";
import { ShareService } from "../services/share.service.ts";

type ShareSetup = FeatureSetup<typeof ShareModule.dependencies, undefined, ShareRepositories>;

export class ShareModule implements ShareApiContract {
  static readonly contract = ShareApi;
  static readonly dependencies = {
    dataRetention: DataRetentionApi,
    authorization: AuthzApi,
    projects: ProjectApi,
    storedObjects: StoredObjectApi,
  };

  readonly #shares: ShareService;
  readonly #removedTraces: ShareRemovedTraceService;
  readonly #retention: DataRetentionApi;
  readonly #personalProjects: SharePersonalProjectService;

  private constructor(options: {
    shares: ShareService;
    personalProjects: SharePersonalProjectService;
    removedTraces: ShareRemovedTraceService;
    retention: DataRetentionApi;
  }) {
    this.#shares = options.shares;
    this.#removedTraces = options.removedTraces;
    this.#retention = options.retention;
    this.#personalProjects = options.personalProjects;
  }

  static create(setup: ShareSetup): ShareModule {
    const { dataRetention, authorization, projects, storedObjects } = setup.dependencies;
    const repository = LedgerShareRepository.create({
      head: setup.repositories.shares,
      grants: setup.repositories.grants,
      authz: authorization,
      projects,
    });

    const { cache } = setup.repositories;

    return new ShareModule({
      shares: ShareService.create({
        repository,
        dataRetention,
        permissions: authorization,
        projects,
        cache,
        pictures: storedObjects,
      }),
      removedTraces: ShareRemovedTraceService.create({ repository, cache }),
      retention: dataRetention,
      personalProjects: SharePersonalProjectService.create(authorization),
    });
  }

  /** Revokes a project's trace links once project records trace sharing disabled. */
  revocationPipeline(): ShareTraceSharingRevocationPipeline {
    return buildShareTraceSharingRevocationPipeline({ shares: this.#shares });
  }

  /** Holds the cached share pages of traces archived, restored or marked for erasure. */
  traceRemovalHoldsPipeline(): ShareTraceRemovalHoldsPipeline {
    return buildShareTraceRemovalHoldsPipeline({ shares: this.#removedTraces });
  }

  listForResource(input: ShareResourceInput): Promise<ShareLink[]> {
    return this.#shares.listForResource(input);
  }

  resolveForViewer(input: ResolveShareInput): Promise<ShareWithProject> {
    return this.#shares.resolveForViewer(input);
  }

  createShare(input: CreateShareInput): Promise<ShareLink> {
    return this.#shares.createShare(input);
  }

  revokeById(input: RevokeShareInput): Promise<void> {
    return this.#shares.revokeById(input);
  }

  unshare(input: ShareResourceInput): Promise<void> {
    return this.#shares.unshare(input);
  }

  countTraceShares(input: ShareProjectScope): Promise<number> {
    return this.#shares.countTraceShares(input);
  }

  revokeAllTraceShares(projectId: string): Promise<void> {
    return this.#shares.revokeAllTraceShares(projectId);
  }

  /** A pin is retention state; share only guards the trace's release. */
  async pinTrace(input: PinTraceInput, by: { id: string }): Promise<PinnedTrace> {
    await this.#personalProjects.authorizePin({ projectId: input.projectId, userId: by.id });
    return this.#retention.pin(input);
  }

  async unpinTrace(input: TracePinInput, by: { id: string }): Promise<void> {
    await this.#personalProjects.authorizePin({ projectId: input.projectId, userId: by.id });
    return this.#shares.unpinTrace(input);
  }

  findTracePin(input: TracePinInput): Promise<PinnedTrace | null> {
    return this.#retention.findPin(input);
  }

  listTracePins(input: ShareProjectScope): Promise<PinnedTrace[]> {
    return this.#retention.listByProject(input);
  }

  getPictureAddresses(input: SharePictureAddressesInput): Promise<Record<string, string>> {
    return this.#shares.getPictureAddresses(input);
  }

  /** `GET /api/share/picture`: a share page's outside picture, for a viewer with no session. */
  proxyPicture(input: SharePictureRequest & { callerAddress: string | null }): Promise<Response> {
    return this.#shares.proxyPicture(input);
  }

  findCachedPayload(input: SharedPayloadCacheInput): Promise<unknown> {
    return this.#shares.findCachedPayload(input);
  }

  cachePayload(input: SharedPayloadCacheInput & { payload: unknown }): Promise<void> {
    return this.#shares.cachePayload(input);
  }
}
