import type { AuthzApi } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  type ErasureRequestDetail,
  type ErasureRequestList,
  type ErasureRequestRow,
  type ErasureRetryResult,
  NoMatchingTracesError,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  type TraceErasureFiled,
  TraceErasureRequestNotFoundError,
  type TraceErasureSource,
  TraceRemovalForbiddenError,
  type TracesByUser,
} from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type {
  TraceErasureRequestRecord,
  TraceErasureRequestRepository,
} from "../repositories/trace-erasure-request.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import {
  erasureProgressPercent,
  countRemainingTraces,
} from "../rules/trace-erasure-request.rules.ts";
import {
  chunkTraceIds,
  erasureFloorMs,
  TRACE_ERASURE_KSUID_RESOURCE,
} from "../rules/trace-removal.rules.ts";
import type { TraceErasureRecoveryService } from "./trace-erasure-recovery.service.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

/** How many requests the Data deletion history shows. */
const ERASURE_HISTORY_LIMIT = 200;

type TraceErasureServiceDeps = {
  removals: TraceRemovalRepository;
  requests: TraceErasureRequestRepository;
  projects: Pick<
    ProjectApi,
    "getOrganizationId" | "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds"
  >;
  authz: Pick<AuthzApi, "canBatchByIds">;
  users: Pick<UserApi, "getProfiles">;
  commands: TraceRemovalCommandsService;
  recovery: Pick<TraceErasureRecoveryService, "retryFailedChunks">;
};

type PermittedProject = { id: string; name: string };

type ErasureFiling = {
  organizationId: string;
  requestedByUserId: string;
  reference: string | null;
  subject: { kind: "traces" | "user_id"; userId: string | null };
  source: TraceErasureSource;
  traceIdsByProject: ReadonlyMap<string, readonly string[]>;
};

/**
 * GDPR erasure requests (ADR-217). Filing records the request and marks its traces in chunks, which
 * hides them at once; each owner then erases its rows. Organization reads and filings keep only
 * the projects where the caller holds `traces:delete`, and refuse when none is left.
 */
export class TraceErasureService {
  private constructor(private readonly deps: TraceErasureServiceDeps) {}

  static create(deps: TraceErasureServiceDeps): TraceErasureService {
    return new TraceErasureService(deps);
  }

  async requestTraceErasure({
    projectId,
    traceIds,
    reference,
    source,
    callerUserId,
  }: {
    projectId: string;
    traceIds: readonly string[];
    reference?: string | undefined;
    source: TraceErasureSource;
    callerUserId: string;
  }): Promise<TraceErasureFiled> {
    const organizationId = await this.deps.projects.getOrganizationId(projectId);
    return this.file({
      organizationId,
      requestedByUserId: callerUserId,
      reference: reference ?? null,
      subject: { kind: "traces", userId: null },
      source,
      traceIdsByProject: new Map([[projectId, [...new Set(traceIds)]]]),
    });
  }

  async findTracesByUser({
    organizationId,
    userId,
    callerUserId,
  }: {
    organizationId: string;
    userId: string;
    callerUserId: string;
  }): Promise<TracesByUser> {
    const projects = await this.permittedProjects({ organizationId, callerUserId });
    const counts = await this.deps.removals.countByUserId({
      tenantIds: projects.map((project) => project.id),
      userId,
    });
    const byProject = new Map(counts.map((count) => [count.tenantId, count]));
    const firsts = counts.flatMap((count) => count.firstOccurredAt ?? []);
    const lasts = counts.flatMap((count) => count.lastOccurredAt ?? []);
    return {
      total: counts.reduce((sum, count) => sum + count.count, 0),
      firstOccurredAt: firsts.length === 0 ? null : Math.min(...firsts),
      lastOccurredAt: lasts.length === 0 ? null : Math.max(...lasts),
      projects: projects.map((project) => ({
        projectId: project.id,
        projectName: project.name,
        count: byProject.get(project.id)?.count ?? 0,
      })),
    };
  }

  async requestUserErasure({
    organizationId,
    userId,
    projectIds,
    reference,
    callerUserId,
  }: {
    organizationId: string;
    userId: string;
    projectIds?: readonly string[] | undefined;
    reference?: string | undefined;
    callerUserId: string;
  }): Promise<TraceErasureFiled> {
    const permitted = await this.permittedProjects({ organizationId, callerUserId });
    const named = projectIds === undefined ? null : new Set(projectIds);
    const kept = permitted.filter((project) => named === null || named.has(project.id));
    if (kept.length === 0) throw new TraceRemovalForbiddenError();
    const traceIdsByProject = new Map<string, string[]>();
    for (const project of kept) {
      const traceIds = await this.traceIdsOfUser({ projectId: project.id, userId });
      if (traceIds.length > 0) traceIdsByProject.set(project.id, traceIds);
    }
    if (traceIdsByProject.size === 0) throw new NoMatchingTracesError();
    return this.file({
      organizationId,
      requestedByUserId: callerUserId,
      reference: reference ?? null,
      subject: { kind: "user_id", userId },
      source: "settings",
      traceIdsByProject,
    });
  }

  async listErasureRequests({
    organizationId,
    callerUserId,
  }: {
    organizationId: string;
    callerUserId: string;
  }): Promise<ErasureRequestList> {
    const permitted = await this.permittedProjects({ organizationId, callerUserId });
    const permittedIds = new Set(permitted.map((project) => project.id));
    const records = await this.deps.requests.listByOrganization({
      organizationId,
      limit: ERASURE_HISTORY_LIMIT,
    });
    const visible = records.filter((record) => touches(record, permittedIds));
    return { requests: await this.rowsOf(visible) };
  }

  async getErasureRequest({
    organizationId,
    requestId,
    callerUserId,
  }: {
    organizationId: string;
    requestId: string;
    callerUserId: string;
  }): Promise<ErasureRequestDetail> {
    const record = await this.permittedRecord({ organizationId, requestId, callerUserId });
    const [row] = await this.rowsOf([record]);
    if (!row) throw new TraceErasureRequestNotFoundError(requestId);
    return {
      ...row,
      timeline: record.timeline,
      remainingTraceCount: countRemainingTraces(record),
    };
  }

  /** Marks the failed chunks again; answers zero chunks when the request is not failed. */
  async retryErasureRequest({
    organizationId,
    requestId,
    callerUserId,
  }: {
    organizationId: string;
    requestId: string;
    callerUserId: string;
  }): Promise<ErasureRetryResult> {
    const record = await this.permittedRecord({ organizationId, requestId, callerUserId });
    return this.deps.recovery.retryFailedChunks({ record, callerUserId });
  }

  /** A request touching a project where the caller holds `traces:delete`; not found otherwise. */
  private async permittedRecord({
    organizationId,
    requestId,
    callerUserId,
  }: {
    organizationId: string;
    requestId: string;
    callerUserId: string;
  }): Promise<TraceErasureRequestRecord> {
    const permitted = await this.permittedProjects({ organizationId, callerUserId });
    const record = await this.deps.requests.findById({ organizationId, requestId });
    if (!record || !touches(record, new Set(permitted.map((project) => project.id)))) {
      throw new TraceErasureRequestNotFoundError(requestId);
    }
    return record;
  }

  /** The organization's live projects where the caller holds `traces:delete`; refuses when none. */
  private async permittedProjects({
    organizationId,
    callerUserId,
  }: {
    organizationId: string;
    callerUserId: string;
  }): Promise<PermittedProject[]> {
    const { projects, authz } = this.deps;
    const ids = await projects.findLiveNonGovernanceIdsByOrganization({ organizationId });
    const identities = ids.length === 0 ? [] : await projects.listNamesByIds({ projectIds: ids });
    const inOrganization = identities.filter(
      (project) => project.organizationId === organizationId,
    );
    const decision = await authz.canBatchByIds({
      principal: { type: "user", id: callerUserId },
      permission: "traces:delete",
      organizationId,
      teams: [],
      projects: inOrganization.map((project) => ({
        projectId: project.id,
        teamId: project.teamId,
      })),
    });
    const permitted = inOrganization
      .filter((project) => decision.projects.get(project.id) === true)
      .map((project) => ({ id: project.id, name: project.name }));
    if (permitted.length === 0) throw new TraceRemovalForbiddenError();
    return permitted;
  }

  private async traceIdsOfUser({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<string[]> {
    const traceIds: string[] = [];
    let afterTraceId = "";
    for (;;) {
      const page = await this.deps.removals.findTraceIdsByUserId({
        tenantId: projectId,
        userId,
        afterTraceId,
        limit: TRACE_REMOVAL_EVENT_CHUNK_SIZE,
      });
      traceIds.push(...page);
      const last = page[page.length - 1];
      if (page.length < TRACE_REMOVAL_EVENT_CHUNK_SIZE || last === undefined) return traceIds;
      afterTraceId = last;
    }
  }

  /** Records the request, then marks each project's traces chunk by chunk. */
  private async file(filing: ErasureFiling): Promise<TraceErasureFiled> {
    const { erasure } = this.deps.commands;
    const requestId = generate(TRACE_ERASURE_KSUID_RESOURCE).toString();
    const projectIds = [...filing.traceIdsByProject.keys()];
    const traceCount = [...filing.traceIdsByProject.values()].reduce(
      (sum, traceIds) => sum + traceIds.length,
      0,
    );
    await erasure.requestErasure.send({
      tenantId: filing.organizationId,
      requestId,
      organizationId: filing.organizationId,
      requestedByUserId: filing.requestedByUserId,
      reference: filing.reference,
      subject: filing.subject,
      source: filing.source,
      projectIds,
      traceCount,
    });
    for (const [projectId, traceIds] of filing.traceIdsByProject) {
      const chunks = chunkTraceIds(traceIds);
      for (const [index, chunk] of chunks.entries()) {
        // Read before the mark: the erase deletes the rows that hold these times.
        const tracesFromMs = erasureFloorMs({
          traceIds: chunk,
          firstSeen: await this.deps.removals.findFirstSeen({
            tenantId: projectId,
            traceIds: chunk,
          }),
        });
        await erasure.markTraces.send({
          tenantId: filing.organizationId,
          requestId,
          organizationId: filing.organizationId,
          projectId,
          requestedByUserId: filing.requestedByUserId,
          traceIds: chunk,
          chunk: { index, count: chunks.length },
          ...(tracesFromMs === undefined ? {} : { tracesFromMs }),
        });
      }
    }
    return { requestId, traceCount };
  }

  private async rowsOf(
    records: readonly TraceErasureRequestRecord[],
  ): Promise<ErasureRequestRow[]> {
    if (records.length === 0) return [];
    const userIds = [...new Set(records.map((record) => record.requestedByUserId))];
    const projectIds = [...new Set(records.flatMap((record) => record.projectIds))];
    const [profiles, projects] = await Promise.all([
      this.deps.users.getProfiles({ userIds }),
      this.deps.projects.listNamesByIds({ projectIds }),
    ]);
    const people = new Map(profiles.map((profile) => [profile.id, profile]));
    const names = new Map(projects.map((project) => [project.id, project.name]));
    return records.map((record) => {
      const person = people.get(record.requestedByUserId);
      return {
        id: record.requestId,
        requestedAt: record.requestedAt,
        requestedBy: {
          id: record.requestedByUserId,
          name: person?.name ?? null,
          email: person?.email ?? null,
        },
        subject: { kind: record.subjectKind, userId: record.subjectUserId, source: record.source },
        reference: record.reference,
        traceCount: record.traceCount,
        status: record.status,
        progressPercent: erasureProgressPercent(record),
        finishedAt: record.finishedAt,
        projects: record.projectIds.map((id) => ({ id, name: names.get(id) ?? id })),
      };
    });
  }
}

function touches(record: TraceErasureRequestRecord, projectIds: ReadonlySet<string>): boolean {
  return record.projectIds.some((projectId) => projectIds.has(projectId));
}
