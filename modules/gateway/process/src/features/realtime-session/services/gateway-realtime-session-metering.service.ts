/**
 * @see ADR-097
 * Usage reports of a realtime voice session. Each report is confirmed as its own spend record,
 * so every budget on the key's chain is debited while the call runs. A session that never reports
 * closes with its cost unknown, and still takes a report that arrives late.
 */
import { createHash } from "crypto";

import {
  isUnpricedRateVersion,
  type GatewayRealtimeMetering,
  type GatewayRealtimeSession,
  type GatewayRealtimeUsageReceipt,
  type SpendUsage,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import {
  isEmptyRealtimeUsage,
  realtimeReportSpendRecordId,
  REALTIME_FINAL_REPORT_KEY,
  REALTIME_LATE_TOTAL_REPORT_KEY,
  REALTIME_REPORT_REQUEST_TYPE,
  REALTIME_UNNAMED_TRANSCRIPTION_MODEL,
  remainingRealtimeUsage,
  sanitiseRealtimeReportKey,
  sumRealtimeUsage,
} from "../../../rules/gateway-realtime-session-metering.rules.ts";
import {
  lateRealtimeCloseReason,
  REALTIME_UNREPORTED_CLOSE_REASONS,
  realtimeCloseReason,
  takesLateRealtimeReports,
} from "../../../rules/gateway-realtime-unreported-session.rules.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";
import { GatewayRealtimeBudgetService } from "./gateway-realtime-budget.service.ts";
import {
  GatewayRealtimeSessionService,
  type GatewayRealtimeSessionAttribution,
  type GatewayRealtimeSessionCollaborators,
} from "./gateway-realtime-session.service.ts";
import { GatewayRealtimeUnreportedSessionService } from "./gateway-realtime-unreported-session.service.ts";

const logger = createLogger("langwatch:gateway:realtime-session-metering");

/** Why a session closed by the sweep rather than by its own closing report says it closed. */
export const REALTIME_SETTLEMENT_REASONS = {
  reported: "closed by window; reported usage stands",
  orphaned: "gateway lost the session; closed at recorded usage",
} as const;

type ReportContext = {
  session: GatewayRealtimeSession;
  attribution: GatewayRealtimeSessionAttribution;
  now: Instant;
  durationMs: number;
  usage: Partial<SpendUsage>;
  source: GatewayRealtimeMetering | undefined;
  collaborators: GatewayRealtimeSessionCollaborators;
  receipt: (
    status: GatewayRealtimeUsageReceipt["status"],
    moved: { costNanoUsd: number; ownRecordNanoUsd?: number },
  ) => Promise<GatewayRealtimeUsageReceipt>;
};

/** A report's own identity: what names it, what prices it and whether it is the last one. */
type ReportNaming = {
  reportKey: string | undefined;
  model: string | undefined;
  pricedAs: "transcription" | undefined;
  final: boolean;
};

type RecordedReport = {
  status: "recorded" | "duplicate";
  costNanoUsd: number;
  /** The report's model when no rate covers it. */
  unpricedModel?: string | undefined;
};

export class GatewayRealtimeSessionMeteringService {
  static create(): GatewayRealtimeSessionMeteringService {
    return new GatewayRealtimeSessionMeteringService(GatewayRealtimeSessionService.create());
  }

  private readonly unreported: GatewayRealtimeUnreportedSessionService;

  private constructor(private readonly sessions: GatewayRealtimeSessionService) {
    this.unreported = GatewayRealtimeUnreportedSessionService.create({ sessions });
  }

  /**
   * Records one usage report. A keyed one is its own spend record and closes only if final. One
   * with no key and no `final` is the session total: what the keyed reports have not recorded is
   * confirmed on the session's own record. A session closed with nothing reported takes both.
   */
  async reportRealtimeSessionUsage(params: {
    sessionId: string;
    projectId: string;
    virtualKeyId: string;
    usage?: Partial<SpendUsage>;
    reportKey?: string;
    model?: string;
    pricedAs?: "transcription";
    final?: boolean;
    durationMs?: number;
    source?: GatewayRealtimeMetering;
    now?: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<GatewayRealtimeUsageReceipt | "not_found"> {
    const { collaborators } = params;
    // Matched on the key as well as the project: a project's keys share it, and a session id
    // is a gateway request id another key's response header carries, so the project alone
    // would let one key write usage onto a session another key opened.
    const session = await collaborators.sessions.findForReport({
      sessionId: params.sessionId,
      projectId: params.projectId,
      virtualKeyId: params.virtualKeyId,
    });
    if (!session) return "not_found";

    const now = params.now ?? nowInstant();
    const attribution = await this.sessions.findRealtimeSessionAttribution({
      session,
      collaborators,
    });
    const receipt = this.receiptBuilder({ session, attribution, now, collaborators });

    const isLate = takesLateRealtimeReports({ session });
    if ((session.status === "CLOSED" && !isLate) || session.status === "FAILED") {
      logger.info(
        { sessionId: session.id, status: session.status },
        "a realtime usage report arrived for a session that is no longer open",
      );

      return receipt("already_closed", { costNanoUsd: 0 });
    }

    const usage = params.usage ?? {};
    const isEmpty = isEmptyRealtimeUsage({ usage });
    // A closing report that carries usage and names no key is the `final` report. One that
    // carries none is a bare close, whatever key it names.
    const keyed = !isEmpty && (params.reportKey !== undefined || params.final === true);
    const durationMs =
      params.durationMs ?? Math.max(0, now.epochMilliseconds - session.mintedAt.epochMilliseconds);

    // A keyed report that measured nothing is the gateway saying the call is still running:
    // it moves no money, so it leaves no spend record, only the time it was heard.
    if (!isLate && params.reportKey !== undefined && !params.final && isEmpty) {
      await collaborators.sessions.markHeardFrom({
        sessionId: session.id,
        projectId: session.projectId,
        at: now,
      });

      return receipt("recorded", { costNanoUsd: 0 });
    }

    const report: ReportContext = {
      session,
      attribution,
      now,
      durationMs,
      usage,
      source: params.source,
      collaborators,
      receipt,
    };
    const naming: ReportNaming = {
      reportKey: params.reportKey,
      model: params.model,
      pricedAs: params.pricedAs,
      final: params.final === true,
    };
    if (isLate) {
      // Only a duration the caller stated: the time since the mint is not the call's.
      return this.reportLateUsage({ ...report, ...naming, durationMs: params.durationMs ?? 0 });
    }
    if (keyed) return this.reportKeyedUsage({ ...report, ...naming });

    return this.reportSessionTotal(report);
  }

  private receiptBuilder(params: {
    session: GatewayRealtimeSession;
    attribution: GatewayRealtimeSessionAttribution;
    now: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): ReportContext["receipt"] {
    const { session } = params;

    return async (status, moved) => ({
      status,
      costNanoUsd: moved.costNanoUsd,
      sessionCostNanoUsd: session.reportedCostNanoUsd + moved.costNanoUsd,
      budget: await GatewayRealtimeBudgetService.create().findBudgetVerdict({
        ...params,
        unreportedNanoUsd: moved.ownRecordNanoUsd ?? 0,
      }),
    });
  }

  private async reportKeyedUsage(
    params: ReportContext & ReportNaming,
  ): Promise<GatewayRealtimeUsageReceipt> {
    const { session, attribution, now, collaborators, receipt } = params;
    const reportKey = storedReportKey({
      reportKey: params.reportKey ?? REALTIME_FINAL_REPORT_KEY,
    });
    const recorded = await this.recordReport({
      session,
      reportKey,
      usage: params.usage,
      model: reportModelOf({ session, model: params.model, pricedAs: params.pricedAs }),
      attribution,
      now,
      collaborators,
    });
    const moved = { costNanoUsd: recorded.status === "recorded" ? recorded.costNanoUsd : 0 };
    if (await this.unreported.hasClosedMeanwhile({ session, collaborators })) {
      await this.unreported.settleReport({
        ...params,
        reportKey,
        recorded,
        reason: lateRealtimeCloseReason({ isClosing: params.final, source: params.source }),
      });

      return receipt(params.final ? "closed" : recorded.status, moved);
    }
    if (!params.final) return receipt(recorded.status, moved);

    await this.sessions.closeAndConfirmRealtimeSession({
      session,
      usage: {},
      occurredAt: now,
      durationMs: params.durationMs,
      reason: realtimeCloseReason(params.source),
      attribution,
      collaborators,
    });

    return receipt("closed", moved);
  }

  /**
   * Usage of a session that closed with none reported. It is recorded as a report of its own, a
   * session total less what the reports before it hold, and the session's own record is then
   * confirmed at nothing, since what it stood for is no longer unknown.
   */
  private async reportLateUsage(
    params: ReportContext & ReportNaming,
  ): Promise<GatewayRealtimeUsageReceipt> {
    const { session, attribution, now, collaborators } = params;
    const isTotal = params.reportKey === undefined && !params.final;
    // With no report before it, a total settles the session's own record as it does while the
    // session is open: one whose settlement stopped halfway is then confirmed once when resent.
    if (isTotal && session.reportCount === 0 && !isEmptyRealtimeUsage({ usage: params.usage })) {
      return this.reportSessionTotal(params);
    }
    const usage = isTotal
      ? await this.unrecordedUsage({ session, total: params.usage, collaborators })
      : params.usage;
    const isClosing = isTotal || params.final;
    const reason = lateRealtimeCloseReason({ isClosing, source: params.source });
    if (isEmptyRealtimeUsage({ usage })) {
      if (!isClosing || session.reportCount === 0) {
        return params.receipt("already_closed", { costNanoUsd: 0 });
      }
      await this.unreported.restate({ ...params, reason });

      return params.receipt("closed", { costNanoUsd: 0 });
    }

    const reportKey = isTotal
      ? REALTIME_LATE_TOTAL_REPORT_KEY
      : storedReportKey({ reportKey: params.reportKey ?? REALTIME_FINAL_REPORT_KEY });
    const recorded = await this.recordReport({
      session,
      reportKey,
      usage,
      model: reportModelOf({ session, model: params.model, pricedAs: params.pricedAs }),
      attribution,
      now,
      collaborators,
    });
    await this.unreported.settleReport({ ...params, reportKey, usage, recorded, reason });
    const costNanoUsd = recorded.status === "recorded" ? recorded.costNanoUsd : 0;

    return params.receipt(isClosing ? "closed" : recorded.status, { costNanoUsd });
  }

  /** What a session total holds beyond the reports already recorded. */
  private async unrecordedUsage(params: {
    session: GatewayRealtimeSession;
    total: Partial<SpendUsage>;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<SpendUsage> {
    const reports = await params.collaborators.sessions.findReports({
      sessionId: params.session.id,
      projectId: params.session.projectId,
    });

    return remainingRealtimeUsage({
      total: params.total,
      reported: sumRealtimeUsage({ usages: reports.map((report) => report.usage) }),
    });
  }

  /**
   * The session total, or a bare close. Reports are read only when some were recorded, so
   * a session that never sent one closes on exactly the read path it always did. One the client
   * meters that measured nothing at all closes with its cost unknown.
   */
  private async reportSessionTotal(params: ReportContext): Promise<GatewayRealtimeUsageReceipt> {
    const { session, attribution, collaborators } = params;
    if (this.unreported.isUnreported(session) && isEmptyRealtimeUsage({ usage: params.usage })) {
      const close = await this.unreported.close({
        session,
        reason: REALTIME_UNREPORTED_CLOSE_REASONS.closed,
        now: params.now,
        collaborators,
      });
      if (close.outcome === "settled") return params.receipt("closed", { costNanoUsd: 0 });

      return this.reportSessionTotal({
        ...params,
        session: close.session,
        receipt: this.receiptBuilder({ ...params, session: close.session }),
      });
    }
    const reports =
      session.reportCount > 0
        ? await collaborators.sessions.findReports({
            sessionId: session.id,
            projectId: session.projectId,
          })
        : [];
    const closed = await this.sessions.closeAndConfirmRealtimeSession({
      session,
      usage: remainingRealtimeUsage({
        total: params.usage,
        reported: sumRealtimeUsage({ usages: reports.map((report) => report.usage) }),
      }),
      occurredAt: params.now,
      durationMs: params.durationMs,
      reason: realtimeCloseReason(params.source),
      attribution,
      reports,
      collaborators,
    });
    const isSettled =
      closed.closed ||
      (await this.unreported.settleTotal({
        ...params,
        reason: realtimeCloseReason(params.source),
        costNanoUsd: closed.costNanoUsd,
        unpricedModel: closed.unpricedModel,
      }));
    const ownRecordNanoUsd = isSettled ? closed.costNanoUsd : 0;

    return params.receipt("closed", { costNanoUsd: ownRecordNanoUsd, ownRecordNanoUsd });
  }

  /**
   * Settles a metered session nothing closed. One the client meters that never reported closes
   * with its cost unknown; any other closes at what its reports recorded, since the gateway
   * recorded every response it saw and a client that reported is taken at its word.
   */
  async settleUnreportedRealtimeSession(params: {
    session: GatewayRealtimeSession;
    reason?: string;
    now?: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<"unreported" | "closed"> {
    const { session, collaborators } = params;
    const now = params.now ?? nowInstant();
    if (this.unreported.isUnreported(session)) {
      const close = await this.unreported.close({
        session,
        reason: REALTIME_UNREPORTED_CLOSE_REASONS.silent,
        now,
        collaborators,
      });
      if (close.outcome === "settled") return "unreported";

      return this.settleUnreportedRealtimeSession({ ...params, session: close.session });
    }

    const lastHeardAt = session.lastReportAt ?? session.mintedAt;
    await this.sessions.closeAndConfirmRealtimeSession({
      session,
      usage: {},
      occurredAt: now,
      durationMs: Math.max(0, lastHeardAt.epochMilliseconds - session.mintedAt.epochMilliseconds),
      endedAt: lastHeardAt,
      reason: params.reason ?? REALTIME_SETTLEMENT_REASONS.reported,
      attribution: await this.sessions.findRealtimeSessionAttribution({ session, collaborators }),
      collaborators,
    });

    return "closed";
  }

  /**
   * Confirms a report as its own spend record, then stores it. The confirmation goes first and
   * collapses on its id, so a crash between the two replays safely; a key already stored is
   * answered without confirming again, so a redelivery cannot restate what the first one said.
   */
  private async recordReport(params: {
    session: GatewayRealtimeSession;
    reportKey: string;
    usage: Partial<SpendUsage>;
    model: string;
    attribution: GatewayRealtimeSessionAttribution;
    now: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<RecordedReport> {
    const { session, reportKey, collaborators } = params;
    const stored = await collaborators.sessions.findReport({
      sessionId: session.id,
      projectId: session.projectId,
      reportKey,
    });
    if (stored) {
      return {
        status: "duplicate",
        costNanoUsd: stored.costNanoUsd,
        unpricedModel: stored.costNanoUsd === 0 ? stored.model : void 0,
      };
    }

    const usage: SpendUsage = { ...EMPTY_SPEND_USAGE, ...params.usage };
    const rated = collaborators.spendRating.rate({ model: params.model, usage });
    await this.sessions.confirmRealtimeSpend({
      session,
      gatewayRequestId: realtimeReportSpendRecordId({ sessionId: session.id, reportKey }),
      requestType: REALTIME_REPORT_REQUEST_TYPE,
      model: params.model,
      usage,
      rated,
      durationMs: 0,
      occurredAt: params.now,
      attribution: params.attribution,
      collaborators,
    });
    const inserted = await collaborators.sessions.recordReport({
      report: {
        sessionId: session.id,
        projectId: session.projectId,
        reportKey,
        model: params.model,
        usage,
        costNanoUsd: rated.costNanoUsd,
        recordedAt: params.now,
      },
    });

    return {
      status: inserted ? "recorded" : "duplicate",
      costNanoUsd: rated.costNanoUsd,
      unpricedModel: isUnpricedRateVersion(rated.rateVersion) ? params.model : void 0,
    };
  }
}

/** The key a report is stored under; one with no storable character keeps its own identity. */
function storedReportKey({ reportKey }: { reportKey: string }): string {
  return (
    sanitiseRealtimeReportKey({ reportKey }) ||
    `k${createHash("sha256").update(reportKey).digest("hex").slice(0, 32)}`
  );
}

/** The catalog id a report is priced under: the one it names, else what it is priced as. */
function reportModelOf({
  session,
  model,
  pricedAs,
}: {
  session: GatewayRealtimeSession;
  model: string | undefined;
  pricedAs: "transcription" | undefined;
}): string {
  if (model) return model;

  if (pricedAs !== "transcription") return session.model;
  return session.transcriptionModel || REALTIME_UNNAMED_TRANSCRIPTION_MODEL;
}
