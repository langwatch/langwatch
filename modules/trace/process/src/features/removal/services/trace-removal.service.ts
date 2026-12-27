import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { generate } from "@langwatch/ksuid";
import {
  type TraceArchiveResult,
  TraceDeletedError,
  type TraceRemovalStateAnswer,
  type TraceRestoreResult,
} from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import {
  chunkTraceIds,
  earliestEraseOf,
  latestRemovalRows,
  removalStateOf,
  retentionEraseOf,
  TRACE_REMOVAL_KSUID_RESOURCE,
} from "../rules/trace-removal.rules.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

type TraceRemovalServiceDeps = {
  authz: Pick<AuthzApi, "authorizeContentPermission">;
  removals: TraceRemovalRepository;
  retention: Pick<DataRetentionApi, "getRetentionDays">;
  users: Pick<UserApi, "getProfiles">;
  commands: TraceRemovalCommandsService;
  now?: () => number;
};

/**
 * Archive and restore within one project (ADR-217). An archived trace is hidden at once and kept
 * until the project's trace retention erases it; a trace deleted forever can never come back.
 */
export class TraceRemovalService {
  private readonly now: () => number;

  private constructor(private readonly deps: TraceRemovalServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  static create(deps: TraceRemovalServiceDeps): TraceRemovalService {
    return new TraceRemovalService(deps);
  }

  async archiveTraces({
    projectId,
    traceIds,
    callerUserId,
  }: {
    projectId: string;
    traceIds: readonly string[];
    callerUserId: string;
  }): Promise<TraceArchiveResult> {
    await this.assertSeesTraces({ projectId, callerUserId });
    const { removals, retention, commands } = this.deps;
    const latest = latestRemovalRows(await removals.findRows({ tenantId: projectId, traceIds }));
    const archivable = [...new Set(traceIds)].filter(
      (traceId) => latest.get(traceId)?.state !== "deleted",
    );
    if (archivable.length === 0) return { archived: 0, eraseAt: null };
    const [occurred, retentionDays] = await Promise.all([
      removals.findOccurredAt({ tenantId: projectId, traceIds: archivable }),
      retention.getRetentionDays({ projectId, category: "traces" }),
    ]);
    const now = this.now();
    const traces = archivable.map((traceId) => {
      const occurredAt = occurred.get(traceId) ?? now;
      return { traceId, occurredAt, ...retentionEraseOf({ occurredAt, retentionDays }) };
    });
    for (const chunk of chunkTraceIds(archivable)) {
      const wanted = new Set(chunk);
      await commands.removal.recordTracesArchived.send({
        tenantId: projectId,
        removalId: generate(TRACE_REMOVAL_KSUID_RESOURCE).toString(),
        actedAt: now,
        projectId,
        archivedByUserId: callerUserId,
        traces: traces.filter((trace) => wanted.has(trace.traceId)),
      });
    }
    return {
      archived: archivable.length,
      ...earliestEraseOf(traces.map((trace) => trace.eraseAt)),
    };
  }

  /**
   * Restores every named trace that is not deleted forever, whether or not its archive is already
   * readable: Undo follows the archive at once, before the worker wrote its rows.
   */
  async restoreTraces({
    projectId,
    traceIds,
    callerUserId,
  }: {
    projectId: string;
    traceIds: readonly string[];
    callerUserId: string;
  }): Promise<TraceRestoreResult> {
    await this.assertSeesTraces({ projectId, callerUserId });
    const { removals, commands } = this.deps;
    const latest = latestRemovalRows(await removals.findRows({ tenantId: projectId, traceIds }));
    const deleted = [...latest.values()].filter((row) => row.state === "deleted");
    if (deleted.length > 0) throw new TraceDeletedError(deleted.map((row) => row.traceId));
    const now = this.now();
    const restored = [...new Set(traceIds)];
    for (const chunk of chunkTraceIds(restored)) {
      await commands.removal.recordTracesRestored.send({
        tenantId: projectId,
        removalId: generate(TRACE_REMOVAL_KSUID_RESOURCE).toString(),
        actedAt: now,
        projectId,
        restoredByUserId: callerUserId,
        traceIds: chunk,
      });
    }
    return { restored: restored.length };
  }

  /** Choosing traces takes seeing them, which `traces:delete` alone is not (ADR-272). */
  private assertSeesTraces({
    projectId,
    callerUserId,
  }: {
    projectId: string;
    callerUserId: string;
  }): Promise<void> {
    return this.deps.authz.authorizeContentPermission({
      principal: { type: "user", id: callerUserId },
      projectId,
      permission: "traces:view",
    });
  }

  async traceRemovalState({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TraceRemovalStateAnswer> {
    const rows = await this.deps.removals.findRows({ tenantId: projectId, traceIds: [traceId] });
    const state = removalStateOf(latestRemovalRows(rows).get(traceId));
    const { removedByUserId, ...rest } = state;
    if (removedByUserId === null) return { ...rest, removedBy: null };
    const [profile] = await this.deps.users.getProfiles({ userIds: [removedByUserId] });
    return { ...rest, removedBy: { id: removedByUserId, name: profile?.name ?? null } };
  }
}
