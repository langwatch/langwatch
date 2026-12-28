import type { AuthzApi } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  type ErasureRequestDetail,
  type ErasureRequestList,
  type ErasureRequestRow,
  type ErasureRetryResult,
  type FiledProject,
  NoMatchingTracesError,
  type TraceErasureFiled,
  TraceErasureRequestNotFoundError,
  type TraceErasureSource,
  TraceRemovalForbiddenError,
  type TracesByUser,
} from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { RequestTraceErasureCommandData } from "../eventing/trace-removal.events.ts";
import type {
  TraceErasureRequestRecord,
  TraceErasureRequestReader,
} from "../repositories/trace-erasure-request.repository.ts";
import type {
  TraceRemovalRepository,
  TraceUserCount,
} from "../repositories/trace-removal.repository.ts";
import {
  SAME_PERSON_REQUEST_LIMIT,
  samePersonRequestIds,
} from "../rules/trace-erasure-marking.rules.ts";
import { erasureProgressPercent, filedTraceCountOf } from "../rules/trace-erasure-request.rules.ts";
import {
  chunkTraceIds,
  erasureFloorOf,
  TRACE_ERASURE_KSUID_RESOURCE,
} from "../rules/trace-removal.rules.ts";
import type { TraceErasureRecoveryService } from "./trace-erasure-recovery.service.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

/** How many requests the Data deletion history shows. */
const ERASURE_HISTORY_LIMIT = 200;

type TraceErasureServiceDeps = {
  removals: TraceRemovalRepository;
  requests: TraceErasureRequestReader;
  projects: Pick<
    ProjectApi,
    "getOrganizationId" | "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds"
  >;
  authz: Pick<AuthzApi, "authorizeContentPermission" | "canBatchByIds">;
  users: Pick<UserApi, "getProfiles">;
  commands: TraceRemovalCommandsService;
  recovery: Pick<TraceErasureRecoveryService, "retryFailedChunks">;
};

type PermittedProject = { id: string; name: string; isPersonal: boolean };

type ErasureFiling = Omit<RequestTraceErasureCommandData, "tenantId" | "requestId">;

/**
 * GDPR erasure requests (ADR-217): filing records one, the worker marks and each owner erases.
 * Organization reads and filings keep only the projects where the caller holds `traces:delete`, and
 * refuse when no shared one is left: everyone administers their own workspace.
 */
export class TraceErasureService {
  private constructor(private readonly deps: TraceErasureServiceDeps) {}

  static create(deps: TraceErasureServiceDeps): TraceErasureService {
    return new TraceErasureService(deps);
  }

  /** Choosing traces takes seeing them; a request by person shows none and does not (ADR-272). */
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
    await this.deps.authz.authorizeContentPermission({
      principal: { type: "user", id: callerUserId },
      projectId,
      permission: "traces:view",
    });
    const organizationId = await this.deps.projects.getOrganizationId(projectId);
    const unique = [...new Set(traceIds)];
    const chunks = chunkTraceIds(unique);
    // Read before the mark: the erase deletes the rows that hold these times.
    const firstSeen = await this.deps.removals.findFirstSeen({
      tenantId: projectId,
      traceIds: unique,
    });
    return this.file({
      organizationId,
      requestedByUserId: callerUserId,
      reference: reference ?? null,
      subject: { kind: "traces", userId: null },
      source,
      projectIds: [projectId],
      traceCount: unique.length,
      filed: [{ projectId, traceCount: unique.length }],
      selected: chunks.map((chunk, index) => ({
        projectId,
        traceIds: chunk,
        chunk: { index, count: chunks.length },
        ...erasureFloorOf({ traceIds: chunk, firstSeen }),
      })),
    });
  }

  async listTracesByUser({
    organizationId,
    userId,
    callerUserId,
  }: {
    organizationId: string;
    userId: string;
    callerUserId: string;
  }): Promise<TracesByUser> {
    const projects = await this.administeredProjects({ organizationId, callerUserId });
    const counts = await this.deps.removals.countByUserId({
      tenantIds: projects.map((project) => project.id),
      userId,
    });
    const byProject = new Map(counts.map((count) => [count.tenantId, count]));
    const firsts = counts.flatMap((count) => count.firstOccurredAt ?? []);
    const lasts = counts.flatMap((count) => count.lastOccurredAt ?? []);
    // A personal workspace shows only when it holds the person's traces: there is one per member.
    const listed = projects.filter(
      (project) => !project.isPersonal || (byProject.get(project.id)?.count ?? 0) > 0,
    );
    return {
      total: counts.reduce((sum, count) => sum + count.count, 0),
      firstOccurredAt: firsts.length === 0 ? null : Math.min(...firsts),
      lastOccurredAt: lasts.length === 0 ? null : Math.max(...lasts),
      projects: listed.map((project) => ({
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
    const permitted = await this.administeredProjects({ organizationId, callerUserId });
    const named = projectIds === undefined ? null : new Set(projectIds);
    const kept = permitted.filter((project) => named === null || named.has(project.id));
    if (kept.length === 0) throw new TraceRemovalForbiddenError();
    const counts = await this.deps.removals.countByUserId({
      tenantIds: kept.map((project) => project.id),
      userId,
    });
    const holding = new Map(
      counts.filter(({ count }) => count > 0).map((entry) => [entry.tenantId, entry]),
    );
    if (holding.size === 0) throw new NoMatchingTracesError();
    const held = kept.flatMap((project) => holding.get(project.id) ?? []);
    const holdingIds = held.map((entry) => entry.tenantId);
    const earlier = await this.deps.requests.findByOrganization({
      organizationId,
      limit: SAME_PERSON_REQUEST_LIMIT,
    });
    const skipMarkedBy = samePersonRequestIds({ requests: earlier, userId });
    const filed = await Promise.all(
      held.map((entry) => this.filedProject({ held: entry, skipMarkedBy })),
    );
    return this.file({
      organizationId,
      requestedByUserId: callerUserId,
      reference: reference ?? null,
      subject: { kind: "user_id", userId },
      source: "settings",
      projectIds: holdingIds,
      traceCount: filed.reduce((sum, project) => sum + project.traceCount, 0),
      filed,
      selected: [],
    });
  }

  async listErasureRequests({
    organizationId,
    callerUserId,
  }: {
    organizationId: string;
    callerUserId: string;
  }): Promise<ErasureRequestList> {
    const permitted = await this.administeredProjects({ organizationId, callerUserId });
    const permittedIds = new Set(permitted.map((project) => project.id));
    const records = await this.deps.requests.findByOrganization({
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
    return { ...row, timeline: record.timeline };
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

  /** The permitted projects, personal ones included, of a caller who administers a shared one. */
  private async administeredProjects(input: {
    organizationId: string;
    callerUserId: string;
  }): Promise<PermittedProject[]> {
    const permitted = await this.permittedProjects(input);
    if (permitted.every((project) => project.isPersonal)) throw new TraceRemovalForbiddenError();
    return permitted;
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
      .map(({ id, name, isPersonal }) => ({ id, name, isPersonal }));
    if (permitted.length === 0) throw new TraceRemovalForbiddenError();
    return permitted;
  }

  /** One command, so the request and its selected traces' marks are recorded together. */
  /** What filing counted in one project, and the window that tells later if traces left it. */
  private async filedProject({
    held,
    skipMarkedBy,
  }: {
    held: TraceUserCount;
    skipMarkedBy: readonly string[];
  }): Promise<FiledProject> {
    const { firstOccurredAt: fromOccurredAt, lastOccurredAt: toOccurredAt } = held;
    if (fromOccurredAt === null || toOccurredAt === null) {
      return { projectId: held.tenantId, traceCount: held.count };
    }
    const window = { fromOccurredAt, toOccurredAt };
    const traceCount = await this.deps.removals.countTracesBetween({
      tenantId: held.tenantId,
      ...window,
      skipMarkedBy,
    });
    return {
      projectId: held.tenantId,
      traceCount: held.count,
      window: { ...window, traceCount },
    };
  }

  private async file(filing: ErasureFiling): Promise<TraceErasureFiled> {
    const requestId = generate(TRACE_ERASURE_KSUID_RESOURCE).toString();
    await this.deps.commands.erasure.requestErasure.send({
      tenantId: filing.organizationId,
      requestId,
      ...filing,
    });
    return { requestId, traceCount: filing.traceCount };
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
      const filed = filedTraceCountOf(record);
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
        filedTraceCount: filed.recorded ? filed.traceCount : null,
        erasedTraceCount: record.erasedTraceCount,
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
