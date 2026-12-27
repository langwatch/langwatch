/**
 * @see ADR-097
 * The record of brokered realtime voice sessions. A session outlives its minting request, its
 * report can land on any replica, and the per-key cap must be counted where every replica sees it.
 */

import type {
  GatewayBudgetCheckInput,
  GatewayBudgetCheckResult,
  GatewayRealtimeMetering,
  GatewayRealtimeSessionRecord,
  GatewayRealtimeSession,
  GatewayRealtimeSessionReport,
  GatewayRealtimeSessionStatus,
  GatewayBudgetResolutionTarget,
  GatewayResolvedBudget,
  SpendUsage,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { ConfirmSpendCommandData } from "../../../eventing/gateway-spend-commands.process.ts";
import type {
  GatewayRealtimeSessionRepository,
  ReserveResult,
  UnreportedSessionCap,
} from "../../../repositories/gateway-realtime-session.repository.ts";
import {
  REALTIME_BUDGET_READ_TIMEOUT_MS,
  REALTIME_SETTLED_KINDS,
  sumRealtimeUsage,
} from "../../../rules/gateway-realtime-session-metering.rules.ts";
import {
  isClientMeteredRealtimeSession,
  REALTIME_UNREPORTED_CLOSE_REASONS,
  REALTIME_UNREPORTED_SESSION_LIMIT,
  REALTIME_UNREPORTED_SESSION_WARNING,
  realtimeUnreportedWindows,
} from "../../../rules/gateway-realtime-unreported-session.rules.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";
import type { GatewayErasedSpendService } from "../../spend/services/gateway-erased-spend.service.ts";
import type { GatewaySpendRating } from "../../spend/services/model-catalog-gateway-spend-rating.service.ts";
import {
  GatewayRealtimeSettlementSpanService,
  type GatewaySpanIngestion,
} from "./gateway-realtime-settlement-span.service.ts";

const logger = createLogger("langwatch:gateway:realtime-session");

/**
 * How far back the cap counts. OpenAI's realtime socket never signals close, so a session can only
 * be closed by a usage report the client may never send, and counting every open row ever would
 * ratchet a key to zero capacity. One hour is that vendor's own maximum session length.
 */
export const REALTIME_OPEN_SESSION_WINDOW_MS = 60 * 60 * 1000;

/** What a session closed by the window rather than by a report says it closed for. */
export const REALTIME_EXPIRY_CLOSE_REASON =
  "no vendor report arrived within the longest possible call";

/** Who a session's spend is charged to beyond its key: what only the control plane can join. */
export type GatewayRealtimeSessionAttribution = {
  principalUserId: string | null;
  teamId: string | null;
};

/**
 * Everything this service reaches outside itself, named rather than resolved from a process
 * singleton: voice settlement writes money, and a second process quietly composing a second
 * database or rating table would give two answers to what one call cost.
 */
export type GatewayRealtimeSessionCollaborators = {
  sessions: GatewayRealtimeSessionRepository;
  /** Prices the vendor's quantities. The one rating seam for the vertical. */
  spendRating: GatewaySpendRating;
  /** Sends the confirmation into the gateway spend pipeline. */
  spendConfirmation: GatewaySpendConfirmation;
  /** Takes the end user off the spend of a session whose trace was deleted forever. */
  erasedSpend: Pick<GatewayErasedSpendService, "outcomeOfErasedTrace">;
  /**
   * Writes the settlement span. Required: a composition that leaves it out
   * settles money with no cost line on the trace, and nothing else reports it.
   */
  spanIngestion: GatewaySpanIngestion;
  /**
   * Joins the key's owner and the project's team onto a confirmation, so their budgets are
   * debited. Absent, a confirmation names the organization, project and key only.
   */
  attribution?:
    | {
        findSessionAttribution(input: {
          virtualKeyId: string;
          projectId: string;
        }): Promise<GatewayRealtimeSessionAttribution>;
      }
    | undefined;
  /**
   * The budget read a usage report answers with, and the budgets that hold a reservation to the
   * unreported limit. Absent, the verdict is unknown and no reservation is held to it.
   */
  budgets?:
    | {
        checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult>;
        resolveApplicableBudgets?(
          input: GatewayBudgetResolutionTarget,
        ): Promise<GatewayResolvedBudget[]>;
      }
    | undefined;
};

export interface ReserveInput {
  sessionId: string;
  projectId: string;
  organizationId: string;
  virtualKeyId: string;
  modelProviderId: string;
  vendor: string;
  agentId?: string;
  model: string;
  /**
   * The customer-facing trace the mint's own span belongs to, so the
   * settlement can write this call's cost back into that trace. Absent for a
   * request with no trace context.
   */
  traceId?: string;
  requestedModel?: string;
  kind?: string;
  metering?: GatewayRealtimeMetering;
  transcriptionModel?: string;
  endUserId?: string;
  credentialExpiresAt?: Instant;
}

/**
 * The record of brokered realtime voice sessions: booking, correlation,
 * closure and expiry. Every call names the collaborators it runs against, so
 * one process can serve more than one composed database.
 */
export class GatewayRealtimeSessionService {
  static create(): GatewayRealtimeSessionService {
    return new GatewayRealtimeSessionService();
  }

  private constructor() {}

  /**
   * Books a session, deciding both per-key limits (open and unreported sessions) in the same
   * transaction that inserts the row. Without its advisory lock two racing mints would both read
   * the count before either insert lands. The limit is read here, at the same instant.
   */
  async reserveRealtimeSession(
    input: ReserveInput & { collaborators: GatewayRealtimeSessionCollaborators },
  ): Promise<ReserveResult> {
    const unreportedCap = await this.findUnreportedCap(input);
    const reserved = await input.collaborators.sessions.reserve({
      session: {
        id: input.sessionId,
        projectId: input.projectId,
        organizationId: input.organizationId,
        virtualKeyId: input.virtualKeyId,
        modelProviderId: input.modelProviderId,
        vendor: input.vendor,
        agentId: input.agentId ?? null,
        model: input.model,
        traceId: input.traceId ?? null,
        requestedModel: input.requestedModel ?? null,
        kind: input.kind ?? null,
        metering: input.metering ?? null,
        transcriptionModel: input.transcriptionModel ?? null,
        endUserId: input.endUserId || null,
        credentialExpiresAt: input.credentialExpiresAt ?? null,
      },
      staleBefore: nowInstant().subtract({ milliseconds: REALTIME_OPEN_SESSION_WINDOW_MS }),
      closeReason: REALTIME_EXPIRY_CLOSE_REASON,
      ...(unreportedCap ? { unreportedCap } : {}),
    });
    const isNearLimit =
      reserved.ok && (reserved.unreported?.count ?? 0) >= REALTIME_UNREPORTED_SESSION_WARNING;

    return reserved.ok && !isNearLimit ? { ok: true } : reserved;
  }

  /**
   * How many unreported sessions the blocking budgets on a reservation let the key hold; none
   * for a session its client does not measure. A budget read that fails or runs long holds the
   * key to nothing: the session is still booked, and its report still debits every budget.
   */
  private async findUnreportedCap(
    input: ReserveInput & { collaborators: GatewayRealtimeSessionCollaborators },
  ): Promise<UnreportedSessionCap | undefined> {
    const { collaborators } = input;
    const budgets = collaborators.budgets;
    if (!budgets?.resolveApplicableBudgets || !isClientMeteredRealtimeSession(input)) return void 0;
    const endUserId = input.endUserId || null;

    const read = async (): Promise<UnreportedSessionCap | undefined> => {
      const attribution = await this.findRealtimeSessionAttribution({
        session: input,
        collaborators,
      });
      const applicable = await budgets.resolveApplicableBudgets?.({
        organizationId: input.organizationId,
        teamId: attribution.teamId,
        projectId: input.projectId,
        virtualKeyId: input.virtualKeyId,
        principalUserId: attribution.principalUserId,
        endUserId,
      });
      const windows = realtimeUnreportedWindows({
        budgets: applicable ?? [],
        providerKey: input.modelProviderId,
        endUserId,
        now: nowInstant(),
      });
      if (windows.length === 0) return void 0;

      return {
        limit: REALTIME_UNREPORTED_SESSION_LIMIT,
        windows,
        kinds: REALTIME_SETTLED_KINDS,
        expiredReason: REALTIME_EXPIRY_CLOSE_REASON,
        unreportedReasons: Object.values(REALTIME_UNREPORTED_CLOSE_REASONS),
      };
    };

    try {
      return await settleWithin({ work: read(), timeoutMs: REALTIME_BUDGET_READ_TIMEOUT_MS });
    } catch (error) {
      logger.warn(
        { error, sessionId: input.sessionId },
        "the budgets of a realtime reservation could not be read; its key is not held to the unreported limit",
      );

      return void 0;
    }
  }

  /** Records what the mint learned after booking: the conversation id, the credential's expiry. */
  async correlateRealtimeSession(params: {
    sessionId: string;
    projectId: string;
    vendorConversationId?: string;
    credentialExpiresAt?: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<boolean> {
    return params.collaborators.sessions.correlate({
      sessionId: params.sessionId,
      projectId: params.projectId,
      ...(params.vendorConversationId === undefined
        ? {}
        : { vendorConversationId: params.vendorConversationId }),
      ...(params.credentialExpiresAt === undefined
        ? {}
        : { credentialExpiresAt: params.credentialExpiresAt }),
    });
  }

  /** Closes a session that never opened, so the cap stops counting it. */
  async releaseRealtimeSession(params: {
    sessionId: string;
    projectId: string;
    status: GatewayRealtimeSessionStatus;
    reason: string;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<boolean> {
    return params.collaborators.sessions.release({
      sessionId: params.sessionId,
      projectId: params.projectId,
      status: params.status,
      closeReason: params.reason.slice(0, 256),
    });
  }

  /**
   * Finds the session a vendor's post-call report belongs to, three ways in order of certainty:
   * the conversation id recorded at mint, the LangWatch session id echoed back, then the single
   * session open for this credential in the window — stopping at exactly one candidate.
   */
  async findMatchingRealtimeSession(params: {
    vendor: string;
    organizationId: string;
    modelProviderId: string;
    vendorConversationId?: string;
    echoedSessionId?: string;
    callStartedAt?: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<GatewayRealtimeSession | null> {
    const sessions = params.collaborators.sessions;
    // Every branch is scoped to the organization that owns the credential the
    // delivery was signed for. A conversation id is the vendor's, not ours, so
    // without that scope one tenant's delivery could name another's session.
    const tenancy = {
      organizationId: params.organizationId,
      vendor: params.vendor,
    };

    if (params.vendorConversationId) {
      const exact = await sessions.findByVendorConversationId({
        ...tenancy,
        vendorConversationId: params.vendorConversationId,
      });
      if (exact) {
        return exact;
      }
    }

    if (params.echoedSessionId) {
      const echoed = await sessions.findById({ ...tenancy, id: params.echoedSessionId });
      if (echoed) {
        return echoed;
      }
    }

    const since = (params.callStartedAt ?? nowInstant()).subtract({
      milliseconds: REALTIME_OPEN_SESSION_WINDOW_MS,
    });
    // Two candidates is already one too many, so two is all that is read.
    const candidates = await sessions.findOpenSince({
      ...tenancy,
      modelProviderId: params.modelProviderId,
      since,
      limit: 2,
    });
    if (candidates.length === 1) {
      return candidates[0] ?? null;
    }

    logger.warn(
      { vendor: params.vendor, candidates: candidates.length },
      "a realtime post-call report matched no single open session; it settles as cost-unknown rather than being charged to a guess",
    );

    return null;
  }

  /**
   * Closes a session with what the vendor reported and confirms its spend, sent into the gateway
   * spend pipeline exactly as its own drainer would, so redelivery collapses on the idempotency
   * key. The vendor's own cost figure is stored beside ours and never billed from.
   */
  async closeAndConfirmRealtimeSession(params: {
    session: GatewayRealtimeSessionRecord;
    usage: Partial<SpendUsage>;
    vendorCostRaw?: unknown;
    occurredAt?: Instant;
    durationMs?: number;
    /** When the call ended, for its span; when it is settled otherwise. */
    endedAt?: Instant;
    reason: string;
    /** Already joined by the caller; otherwise read here. */
    attribution?: GatewayRealtimeSessionAttribution;
    /** The session's reports when the caller already read them; otherwise read after the close. */
    reports?: readonly GatewayRealtimeSessionReport[];
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<{ closed: boolean; costNanoUsd: number }> {
    const occurredAt = params.occurredAt ?? nowInstant();
    const usage: SpendUsage = { ...EMPTY_SPEND_USAGE, ...params.usage };
    const { session, collaborators } = params;

    // Confirmation goes first; the row closes only once it has landed. The other order loses
    // money: a closed row whose confirm failed is never retried, since it is no longer open.
    // Both steps are idempotent, so a repeat confirm/close is a no-op.
    const rated = collaborators.spendRating.rate({ model: session.model, usage });
    await this.confirmRealtimeSpend({
      session,
      gatewayRequestId: session.id,
      requestType: "realtime_session",
      model: session.model,
      usage,
      rated,
      durationMs: params.durationMs ?? 0,
      occurredAt,
      ...(params.attribution ? { attribution: params.attribution } : {}),
      collaborators,
    });

    const closed = await collaborators.sessions.close({
      sessionId: session.id,
      projectId: session.projectId,
      closedAt: occurredAt,
      closeReason: params.reason.slice(0, 256),
      settledCostNanoUsd: rated.costNanoUsd,
      ...(params.vendorCostRaw === undefined ? {} : { vendorCostRaw: params.vendorCostRaw }),
    });
    if (closed === 0) {
      logger.info(
        { sessionId: session.id },
        "a realtime report arrived for a session that was already closed",
      );

      return { closed: false, costNanoUsd: rated.costNanoUsd };
    }

    // One session, one span, emitted by whichever confirmation won the close, so a resent
    // webhook or a retried report adds nothing. It states the whole call: every report
    // recorded while it ran, plus what the session's own record confirmed just now.
    const reports =
      params.reports ??
      (await collaborators.sessions.findReports({
        sessionId: session.id,
        projectId: session.projectId,
      }));
    await GatewayRealtimeSettlementSpanService.create().recordRealtimeSessionSpan({
      session,
      usage: sumRealtimeUsage({ usages: [...reports.map((report) => report.usage), usage] }),
      costNanoUsd: reports.reduce((total, report) => total + report.costNanoUsd, rated.costNanoUsd),
      durationMs: params.durationMs ?? 0,
      occurredAt: params.endedAt ?? occurredAt,
      spanIngestion: collaborators.spanIngestion,
    });

    return { closed: true, costNanoUsd: rated.costNanoUsd };
  }

  /**
   * Confirms the own record of a session that closed for a reason in `restates` at nothing, its
   * reports holding what it cost, and says why it is closed now. Both steps repeat safely.
   */
  async restateRealtimeSession(params: {
    session: GatewayRealtimeSessionRecord;
    reason: string;
    restates: readonly string[];
    attribution: GatewayRealtimeSessionAttribution;
    occurredAt: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<void> {
    const { session, collaborators } = params;
    const usage = EMPTY_SPEND_USAGE;
    await this.confirmRealtimeSpend({
      session,
      gatewayRequestId: session.id,
      requestType: "realtime_session",
      model: session.model,
      usage,
      rated: collaborators.spendRating.rate({ model: session.model, usage }),
      durationMs: 0,
      occurredAt: params.occurredAt,
      attribution: params.attribution,
      collaborators,
    });
    await collaborators.sessions.close({
      sessionId: session.id,
      projectId: session.projectId,
      closedAt: params.occurredAt,
      closeReason: params.reason,
      restates: params.restates,
    });
  }

  /**
   * Sends one confirmation for a session into the gateway spend pipeline, carrying what the
   * gateway would have: the session row holds the organization, key and trace of the mint. An
   * erased session names no trace to match later, so its end user is taken off here (ADR-217).
   */
  async confirmRealtimeSpend(params: {
    session: GatewayRealtimeSessionRecord;
    gatewayRequestId: string;
    requestType: string;
    model: string;
    usage: SpendUsage;
    rated: { costNanoUsd: number; rateVersion: string };
    durationMs: number;
    occurredAt: Instant;
    attribution?: GatewayRealtimeSessionAttribution;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<void> {
    const { session, collaborators } = params;
    const attribution =
      params.attribution ?? (await this.findRealtimeSessionAttribution({ session, collaborators }));
    const data: ConfirmSpendCommandData = {
      gateway_request_id: params.gatewayRequestId,
      occurred_at: params.occurredAt.epochMilliseconds,
      tenantId: session.projectId,
      model: params.model,
      model_provider_id: session.modelProviderId,
      usage: params.usage,
      cost_nano_usd: params.rated.costNanoUsd,
      rate_version: params.rated.rateVersion,
      duration_ms: params.durationMs,
      organization_id: session.organizationId,
      virtual_key_id: session.virtualKeyId,
      request_type: params.requestType,
      admitted_at: session.mintedAt.epochMilliseconds,
      end_user_id: session.endUserId ?? "",
      // The trace is the mint's, so the spend record and the settlement span can be joined.
      trace_id: session.traceId ?? "",
      principal_user_id: attribution.principalUserId ?? "",
      team_id: attribution.teamId ?? "",
      labels: [],
      metadata: "",
    };
    await collaborators.spendConfirmation.confirmSpend(
      session.erasurePending
        ? await collaborators.erasedSpend.outcomeOfErasedTrace({ status: "confirmed", data })
        : data,
    );
  }

  /** The owner and team a session's spend is also charged to; neither when none is composed. */
  async findRealtimeSessionAttribution(params: {
    session: Pick<GatewayRealtimeSessionRecord, "virtualKeyId" | "projectId">;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<GatewayRealtimeSessionAttribution> {
    const reader = params.collaborators.attribution;
    if (!reader) return { principalUserId: null, teamId: null };

    return reader.findSessionAttribution({
      virtualKeyId: params.session.virtualKeyId,
      projectId: params.session.projectId,
    });
  }

  /**
   * Marks as expired the sessions no report ever closed, since a row older than the window cannot
   * still be running and would hold a cap slot forever. It runs under the cap count's own advisory
   * lock, scoped to one key, so it costs one bounded write rather than a table sweep.
   */
  async expireStaleRealtimeSessions(params: {
    virtualKeyId?: string;
    now?: Instant;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<number> {
    const now = params.now ?? nowInstant();

    return params.collaborators.sessions.expireStale({
      ...(params.virtualKeyId ? { virtualKeyId: params.virtualKeyId } : {}),
      now,
      staleBefore: now.subtract({ milliseconds: REALTIME_OPEN_SESSION_WINDOW_MS }),
      closeReason: REALTIME_EXPIRY_CLOSE_REASON,
    });
  }
}

/** Resolves with `work`, or rejects once `timeoutMs` has passed. */
export async function settleWithin<T>({
  work,
  timeoutMs,
}: {
  work: Promise<T>;
  timeoutMs: number;
}): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

  return Promise.race([work, timedOut]);
}

/**
 * Hands a confirmation to the gateway spend pipeline. The port exists so
 * voice settlement reaches the SAME pipeline the drainer sends to. No
 * pipeline registered refuses by name — a dropped one settles as unknown.
 */
export interface GatewaySpendConfirmation {
  confirmSpend(data: ConfirmSpendCommandData): Promise<void>;
}
