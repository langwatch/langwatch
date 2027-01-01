/**
 * @see ADR-097
 * Closing a session as unreported, and settling what is reported for it afterwards. A close and
 * the only report can arrive at the same moment, so both sides read the row again and agree.
 */
import type { GatewayRealtimeSession, SpendUsage } from "@langwatch/gateway-contract";
import type { Instant } from "@langwatch/time";

import { REALTIME_LATE_TOTAL_REPORT_KEY } from "../../../rules/gateway-realtime-session-metering.rules.ts";
import {
  isClientMeteredRealtimeSession,
  isMarkedUnreportedRealtimeSession,
  REALTIME_REPORTABLE_CLOSE_REASONS,
  takesLateRealtimeReports,
} from "../../../rules/gateway-realtime-unreported-session.rules.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";
import type {
  GatewayRealtimeSessionAttribution,
  GatewayRealtimeSessionCollaborators,
  GatewayRealtimeSessionService,
} from "./gateway-realtime-session.service.ts";
import { GatewayRealtimeSettlementSpanService } from "./gateway-realtime-settlement-span.service.ts";

type SessionAt = {
  session: GatewayRealtimeSession;
  now: Instant;
  collaborators: GatewayRealtimeSessionCollaborators;
};

/** A close as unreported, or the session as it stands when a report was stored first. */
export type UnreportedCloseOutcome =
  | { outcome: "settled" }
  | { outcome: "reported"; session: GatewayRealtimeSession };

export class GatewayRealtimeUnreportedSessionService {
  static create({
    sessions,
  }: {
    sessions: GatewayRealtimeSessionService;
  }): GatewayRealtimeUnreportedSessionService {
    return new GatewayRealtimeUnreportedSessionService(sessions);
  }

  private constructor(private readonly sessions: GatewayRealtimeSessionService) {}

  /** Whether nothing has measured a session that only its client can measure. */
  isUnreported(session: GatewayRealtimeSession): boolean {
    return isClientMeteredRealtimeSession(session) && session.reportCount === 0;
  }

  /**
   * Closes a session nothing reported: its spend record stays unconfirmed. Answers the session
   * as it now stands when a report was stored first, for the caller to close at what it holds.
   */
  async close(params: SessionAt & { reason: string }): Promise<UnreportedCloseOutcome> {
    const { session, collaborators } = params;
    const closed = await collaborators.sessions.close({
      sessionId: session.id,
      projectId: session.projectId,
      closedAt: params.now,
      closeReason: params.reason,
      unreportedOnly: true,
    });
    if (closed === 0) {
      const current = await this.reread({ session, collaborators });
      const isOpen = current?.status === "OPEN" || current?.status === "EXPIRED";

      return current && isOpen && current.reportCount > 0
        ? { outcome: "reported", session: current }
        : { outcome: "settled" };
    }
    await GatewayRealtimeSettlementSpanService.create().recordUnreportedSessionSpan({
      session,
      spanIngestion: collaborators.spanIngestion,
    });

    return { outcome: "settled" };
  }

  /** Whether a session read as open and unreported has been closed as unreported since. */
  async hasClosedMeanwhile(params: Omit<SessionAt, "now">): Promise<boolean> {
    if (!this.isUnreported(params.session)) return false;
    const current = await this.reread(params);

    return current !== null && takesLateRealtimeReports({ session: current });
  }

  /**
   * Settles a stored report of a session that had closed as unreported: its own span, then the
   * session's own record confirmed at nothing. A redelivery writes the span only while the
   * session still says it is unreported, which is what a settlement that stopped halfway left.
   */
  async settleReport(
    params: SessionAt & {
      reportKey: string;
      reason: string;
      usage: Partial<SpendUsage>;
      recorded: {
        status: "recorded" | "duplicate";
        costNanoUsd: number;
        unpricedModel?: string | undefined;
      };
      durationMs: number;
      attribution: GatewayRealtimeSessionAttribution;
    },
  ): Promise<void> {
    const isUnsettled = isMarkedUnreportedRealtimeSession({ session: params.session });
    if (params.recorded.status === "recorded" || isUnsettled) {
      await this.recordSpan({ ...params, ...params.recorded });
    }
    await this.restate(params);
  }

  /** Confirms the session's own record at nothing and says why it is closed now. */
  async restate(
    params: SessionAt & { reason: string; attribution: GatewayRealtimeSessionAttribution },
  ): Promise<void> {
    await this.sessions.restateRealtimeSession({
      session: params.session,
      reason: params.reason,
      restates: REALTIME_REPORTABLE_CLOSE_REASONS,
      attribution: params.attribution,
      occurredAt: params.now,
      collaborators: params.collaborators,
    });
  }

  /**
   * Settles a session total confirmed on the own record of a session that is marked unreported:
   * the record stands, and the row and the trace follow it. Answers whether it was so marked.
   */
  async settleTotal(
    params: SessionAt & {
      reason: string;
      usage: Partial<SpendUsage>;
      costNanoUsd: number;
      unpricedModel?: string | undefined;
      durationMs: number;
    },
  ): Promise<boolean> {
    const { session, collaborators } = params;
    const settled = await collaborators.sessions.close({
      sessionId: session.id,
      projectId: session.projectId,
      closedAt: params.now,
      closeReason: params.reason,
      restates: REALTIME_REPORTABLE_CLOSE_REASONS,
      settledCostNanoUsd: params.costNanoUsd,
    });
    if (settled === 0) return false;
    await this.recordSpan({ ...params, reportKey: REALTIME_LATE_TOTAL_REPORT_KEY });

    return true;
  }

  private async recordSpan(
    params: SessionAt & {
      reportKey: string;
      usage: Partial<SpendUsage>;
      costNanoUsd: number;
      unpricedModel?: string | undefined;
      durationMs: number;
    },
  ): Promise<void> {
    await GatewayRealtimeSettlementSpanService.create().recordLateReportSpan({
      session: params.session,
      reportKey: params.reportKey,
      unpricedModel: params.unpricedModel,
      usage: { ...EMPTY_SPEND_USAGE, ...params.usage },
      costNanoUsd: params.costNanoUsd,
      durationMs: params.durationMs,
      spanIngestion: params.collaborators.spanIngestion,
    });
  }

  private reread({
    session,
    collaborators,
  }: Omit<SessionAt, "now">): Promise<GatewayRealtimeSession | null> {
    return collaborators.sessions.findForReport({
      sessionId: session.id,
      projectId: session.projectId,
      virtualKeyId: session.virtualKeyId,
    });
  }
}
