import type {
  GatewayRealtimeSession,
  GatewayRealtimeSessionReport,
  GatewayRealtimeSessionStatus,
} from "@langwatch/gateway-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import { realtimeReportSpendRecordId } from "../../rules/gateway-realtime-session-metering.rules.ts";
import {
  type ErasedSessionSpendRecords,
  GatewayRealtimeSessionRepository,
  type NewGatewayRealtimeSession,
  type NewGatewayRealtimeSessionReport,
  type ReserveResult,
  type UnreportedSessionCap,
} from "../gateway-realtime-session.repository.ts";

/** The Postgres twin's rows in a map; a key's cap is what the test names, or none. */
export class MemoryGatewayRealtimeSessionRepository extends GatewayRealtimeSessionRepository {
  static create(
    input: { maxOpenSessions?: Readonly<Record<string, number>> } = {},
  ): MemoryGatewayRealtimeSessionRepository {
    return new MemoryGatewayRealtimeSessionRepository(input.maxOpenSessions ?? {});
  }

  readonly rows = new Map<string, GatewayRealtimeSession>();
  readonly reports: GatewayRealtimeSessionReport[] = [];

  protected constructor(private readonly maxOpenSessions: Readonly<Record<string, number>>) {
    super();
  }

  async eraseTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<number> {
    let erased = 0;
    for (const [id, row] of this.rows) {
      if (row.projectId !== projectId || row.traceId === null) continue;
      if (!traceIds.includes(row.traceId)) continue;
      this.rows.set(id, {
        ...row,
        traceId: null,
        vendorCostRaw: null,
        endUserId: row.status === "OPEN" ? row.endUserId : null,
        erasurePending: true,
      });
      erased += 1;
    }
    return erased;
  }

  async reserve({
    session,
    staleBefore,
    closeReason,
    unreportedCap,
  }: {
    session: NewGatewayRealtimeSession;
    staleBefore: Instant;
    closeReason: string;
    unreportedCap?: UnreportedSessionCap;
  }): Promise<ReserveResult> {
    const limit = this.maxOpenSessions[session.virtualKeyId];
    if (limit !== undefined) {
      this.expire({
        virtualKeyId: session.virtualKeyId,
        now: nowInstant(),
        staleBefore,
        closeReason,
      });
      const open = this.all().filter(
        (row) => row.virtualKeyId === session.virtualKeyId && row.status === "OPEN",
      ).length;
      if (open >= limit) return { ok: false, reason: "session_limit", open, limit };
    }
    const unreported = unreportedCap
      ? this.unreportedSessions({ virtualKeyId: session.virtualKeyId, cap: unreportedCap })
      : [];
    if (unreportedCap && unreported.length >= unreportedCap.limit) {
      return {
        ok: false,
        reason: "usage_unreported",
        unreported: unreported.length,
        limit: unreportedCap.limit,
        sessionIds: unreported,
      };
    }
    const now = nowInstant();
    this.rows.set(session.id, {
      ...session,
      vendorConversationId: null,
      status: "OPEN",
      mintedAt: now,
      closedAt: null,
      closeReason: null,
      vendorCostRaw: null,
      lastReportAt: null,
      reportedCostNanoUsd: 0,
      reportCount: 0,
      erasurePending: false,
      createdAt: now,
      updatedAt: now,
    });

    return unreportedCap
      ? { ok: true, unreported: { count: unreported.length + 1, limit: unreportedCap.limit } }
      : { ok: true };
  }

  async correlate(input: {
    sessionId: string;
    projectId: string;
    vendorConversationId?: string;
    credentialExpiresAt?: Instant;
  }): Promise<boolean> {
    const row = this.owned(input);
    if (!row) return false;
    this.rows.set(row.id, {
      ...row,
      vendorConversationId: input.vendorConversationId ?? row.vendorConversationId,
      credentialExpiresAt: input.credentialExpiresAt ?? row.credentialExpiresAt,
    });

    return true;
  }

  async release(input: {
    sessionId: string;
    projectId: string;
    status: GatewayRealtimeSessionStatus;
    closeReason: string;
  }): Promise<boolean> {
    const row = this.owned(input);
    if (row?.status !== "OPEN") return false;
    const now = nowInstant();
    this.rows.set(row.id, {
      ...row,
      status: input.status,
      closedAt: now,
      closeReason: input.closeReason,
      endUserId: row.erasurePending ? null : row.endUserId,
      updatedAt: now,
    });

    return true;
  }

  async findByVendorConversationId(input: {
    organizationId: string;
    vendor: string;
    vendorConversationId: string;
  }): Promise<GatewayRealtimeSession | null> {
    return (
      this.all().find(
        (row) =>
          row.organizationId === input.organizationId &&
          row.vendor === input.vendor &&
          row.vendorConversationId === input.vendorConversationId,
      ) ?? null
    );
  }

  async findById(input: {
    organizationId: string;
    vendor: string;
    id: string;
  }): Promise<GatewayRealtimeSession | null> {
    const row = this.rows.get(input.id);
    return row?.organizationId === input.organizationId && row.vendor === input.vendor ? row : null;
  }

  async findOpenSince(input: {
    organizationId: string;
    vendor: string;
    modelProviderId: string;
    since: Instant;
    limit: number;
  }): Promise<GatewayRealtimeSession[]> {
    return this.all()
      .filter(
        (row) =>
          row.organizationId === input.organizationId &&
          row.vendor === input.vendor &&
          row.modelProviderId === input.modelProviderId &&
          row.status === "OPEN" &&
          row.mintedAt.epochMilliseconds > input.since.epochMilliseconds,
      )
      .slice(0, input.limit);
  }

  async findOpenAwaitingVendorReport(input: {
    vendor: string;
    mintedBefore: Instant;
    limit: number;
  }): Promise<GatewayRealtimeSession[]> {
    return this.all()
      .filter(
        (row) =>
          row.vendor === input.vendor &&
          row.status === "OPEN" &&
          row.vendorConversationId !== null &&
          row.mintedAt.epochMilliseconds < input.mintedBefore.epochMilliseconds,
      )
      .toSorted((a, b) => a.mintedAt.epochMilliseconds - b.mintedAt.epochMilliseconds)
      .slice(0, input.limit);
  }

  async findForReport(input: {
    sessionId: string;
    projectId: string;
    virtualKeyId: string;
  }): Promise<GatewayRealtimeSession | null> {
    const row = this.owned(input);
    return row?.virtualKeyId === input.virtualKeyId ? row : null;
  }

  async close(input: {
    sessionId: string;
    projectId: string;
    closedAt: Instant;
    closeReason: string;
    restates?: readonly string[];
    vendorCostRaw?: unknown;
    settledCostNanoUsd?: number;
  }): Promise<number> {
    const row = this.owned(input);
    if (!row) return 0;
    const isRestated =
      row.status === "CLOSED" && (input.restates ?? []).includes(row.closeReason ?? "");
    if (row.status !== "OPEN" && row.status !== "EXPIRED" && !isRestated) return 0;
    this.rows.set(row.id, {
      ...row,
      status: "CLOSED",
      reportedCostNanoUsd: row.reportedCostNanoUsd + (input.settledCostNanoUsd ?? 0),
      closedAt: input.closedAt,
      closeReason: input.closeReason,
      vendorCostRaw:
        input.vendorCostRaw === undefined ? row.vendorCostRaw : toJson(input.vendorCostRaw),
      endUserId: row.erasurePending ? null : row.endUserId,
      updatedAt: nowInstant(),
    });

    return 1;
  }

  async deleteErasedEndedBefore(input: { endedBefore: Instant; limit: number }): Promise<number> {
    const due = this.all()
      .filter((row) => row.erasurePending)
      .filter(
        (row) =>
          (row.closedAt ?? row.mintedAt).epochMilliseconds < input.endedBefore.epochMilliseconds,
      )
      .slice(0, input.limit);
    for (const row of due) {
      this.rows.delete(row.id);
    }
    return due.length;
  }

  async findErasedSpendRecords(input: {
    closedFrom: Instant;
    closedBefore: Instant;
    afterId?: string | undefined;
    limit: number;
  }): Promise<ErasedSessionSpendRecords[]> {
    return this.all()
      .filter((row) => {
        const closedAt = row.closedAt?.epochMilliseconds;
        return (
          row.erasurePending &&
          closedAt !== undefined &&
          closedAt >= input.closedFrom.epochMilliseconds &&
          closedAt < input.closedBefore.epochMilliseconds &&
          row.id > (input.afterId ?? "")
        );
      })
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, input.limit)
      .map((row) => ({
        sessionId: row.id,
        projectId: row.projectId,
        gatewayRequestIds: [
          row.id,
          ...this.reportsOf({ sessionId: row.id, projectId: row.projectId }).map(({ reportKey }) =>
            realtimeReportSpendRecordId({ sessionId: row.id, reportKey }),
          ),
        ],
      }));
  }

  async findReport(input: {
    sessionId: string;
    projectId: string;
    reportKey: string;
  }): Promise<GatewayRealtimeSessionReport | null> {
    return this.reportsOf(input).find((report) => report.reportKey === input.reportKey) ?? null;
  }

  async recordReport({ report }: { report: NewGatewayRealtimeSessionReport }): Promise<boolean> {
    if (await this.findReport(report)) return false;
    const { recordedAt, ...stored } = report;
    this.reports.push({ ...stored, createdAt: recordedAt });
    const row = this.owned(report);
    if (row) {
      this.rows.set(row.id, {
        ...row,
        reportCount: row.reportCount + 1,
        reportedCostNanoUsd: row.reportedCostNanoUsd + report.costNanoUsd,
        lastReportAt: recordedAt,
      });
    }

    return true;
  }

  async markHeardFrom(input: { sessionId: string; projectId: string; at: Instant }): Promise<void> {
    const row = this.owned(input);
    if (row) this.rows.set(row.id, { ...row, lastReportAt: input.at });
  }

  async findReports(input: {
    sessionId: string;
    projectId: string;
  }): Promise<GatewayRealtimeSessionReport[]> {
    return this.reportsOf(input);
  }

  async sumReportCostSince(input: {
    sessionId: string;
    projectId: string;
    since: Instant;
  }): Promise<number> {
    return this.reportsOf(input)
      .filter((report) => report.createdAt.epochMilliseconds >= input.since.epochMilliseconds)
      .reduce((total, report) => total + report.costNanoUsd, 0);
  }

  async findOrphanedGatewaySessions(input: {
    silentSince: Instant;
    limit: number;
  }): Promise<GatewayRealtimeSession[]> {
    return this.all()
      .filter(
        (row) =>
          row.status === "OPEN" &&
          row.metering === "gateway" &&
          (row.lastReportAt ?? row.mintedAt).epochMilliseconds <
            input.silentSince.epochMilliseconds,
      )
      .toSorted((a, b) => a.mintedAt.epochMilliseconds - b.mintedAt.epochMilliseconds)
      .slice(0, input.limit);
  }

  async findAwaitingSettlement(input: {
    kinds: readonly string[];
    mintedBefore: Instant;
    expiredReason: string;
    limit: number;
  }): Promise<GatewayRealtimeSession[]> {
    return this.all()
      .filter(
        (row) =>
          row.metering === "client" &&
          row.kind !== null &&
          input.kinds.includes(row.kind) &&
          row.mintedAt.epochMilliseconds < input.mintedBefore.epochMilliseconds &&
          (row.status === "OPEN" ||
            (row.status === "EXPIRED" && row.closeReason === input.expiredReason)),
      )
      .toSorted((a, b) => a.mintedAt.epochMilliseconds - b.mintedAt.epochMilliseconds)
      .slice(0, input.limit);
  }

  async expireStale(input: {
    virtualKeyId?: string;
    now: Instant;
    staleBefore: Instant;
    closeReason: string;
  }): Promise<number> {
    return this.expire(input);
  }

  private unreportedSessions({
    virtualKeyId,
    cap,
  }: {
    virtualKeyId: string;
    cap: UnreportedSessionCap;
  }): string[] {
    const waiting = this.all().filter(
      (row) =>
        row.virtualKeyId === virtualKeyId &&
        row.metering === "client" &&
        row.kind !== null &&
        cap.kinds.includes(row.kind) &&
        row.reportCount === 0 &&
        (row.status === "OPEN" ||
          (row.status === "EXPIRED" && row.closeReason === cap.expiredReason) ||
          (row.status === "CLOSED" && cap.unreportedReasons.includes(row.closeReason ?? ""))),
    );
    const perWindow = cap.windows.map(({ since, endUserId }) =>
      waiting
        .filter(
          (row) =>
            row.mintedAt.epochMilliseconds >= since.epochMilliseconds &&
            (endUserId === null || row.endUserId === endUserId),
        )
        .toSorted((a, b) => b.mintedAt.epochMilliseconds - a.mintedAt.epochMilliseconds)
        .slice(0, cap.limit)
        .map((row) => row.id),
    );

    return perWindow.reduce<string[]>(
      (fullest, ids) => (ids.length > fullest.length ? ids : fullest),
      [],
    );
  }

  private expire(input: {
    virtualKeyId?: string;
    now: Instant;
    staleBefore: Instant;
    closeReason: string;
  }): number {
    const stale = this.all().filter(
      (row) =>
        row.status === "OPEN" &&
        row.metering !== "gateway" &&
        row.mintedAt.epochMilliseconds < input.staleBefore.epochMilliseconds &&
        (input.virtualKeyId === undefined || row.virtualKeyId === input.virtualKeyId),
    );
    for (const row of stale) {
      this.rows.set(row.id, {
        ...row,
        status: "EXPIRED",
        closedAt: input.now,
        closeReason: input.closeReason,
        endUserId: row.erasurePending ? null : row.endUserId,
        updatedAt: nowInstant(),
      });
    }

    return stale.length;
  }

  private owned(input: { sessionId: string; projectId: string }): GatewayRealtimeSession | null {
    const row = this.rows.get(input.sessionId);
    return row?.projectId === input.projectId ? row : null;
  }

  private reportsOf(input: {
    sessionId: string;
    projectId: string;
  }): GatewayRealtimeSessionReport[] {
    return this.reports.filter(
      (report) => report.sessionId === input.sessionId && report.projectId === input.projectId,
    );
  }

  private all(): GatewayRealtimeSession[] {
    return [...this.rows.values()];
  }
}

/** A cost payload stored as the jsonb column would hand it back. */
function toJson(value: unknown): GatewayRealtimeSession["vendorCostRaw"] {
  return JSON.parse(JSON.stringify(value));
}
