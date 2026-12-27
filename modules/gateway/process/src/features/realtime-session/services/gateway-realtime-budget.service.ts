/**
 * @see ADR-097
 * What the budgets on a realtime session's chain say: how many unreported sessions a reservation
 * may leave, and where they stand after a report. Both reads are bounded and never block a call.
 */
import {
  NANO_USD_PER_USD,
  type GatewayBudgetCheckInput,
  type GatewayBudgetCheckResult,
  type GatewayBudgetResolutionTarget,
  type GatewayRealtimeBudgetVerdict,
  type GatewayRealtimeSession,
  type GatewayResolvedBudget,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type { BucketBoundaryRow } from "../../../repositories/gateway-budget.repository.ts";
import type { UnreportedSessionCap } from "../../../repositories/gateway-realtime-session.repository.ts";
import {
  REALTIME_BUDGET_READ_TIMEOUT_MS,
  REALTIME_LEDGER_LAG_MS,
  REALTIME_SETTLED_KINDS,
} from "../../../rules/gateway-realtime-session-metering.rules.ts";
import {
  isClientMeteredRealtimeSession,
  REALTIME_EXPIRY_CLOSE_REASON,
  REALTIME_UNREPORTED_CLOSE_REASONS,
  REALTIME_UNREPORTED_SESSION_LIMIT,
  realtimeUnreportedWindows,
} from "../../../rules/gateway-realtime-unreported-session.rules.ts";
import type {
  GatewayRealtimeSessionAttribution,
  GatewayRealtimeSessionCollaborators,
  ReserveInput,
} from "./gateway-realtime-session.service.ts";

const logger = createLogger("langwatch:gateway:realtime-budget");

/** The budget reads a session needs. Without the optional ones no reservation has a limit. */
export type GatewayRealtimeBudgets = {
  checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult>;
  resolveApplicableBudgets?(input: GatewayBudgetResolutionTarget): Promise<GatewayResolvedBudget[]>;
  findBucketBoundaries?(input: {
    organizationId: string;
    budgetIds: string[];
  }): Promise<BucketBoundaryRow[]>;
};

export class GatewayRealtimeBudgetService {
  static create(): GatewayRealtimeBudgetService {
    return new GatewayRealtimeBudgetService();
  }

  private constructor() {}

  /**
   * How many unreported sessions the blocking budgets on a reservation let the key hold; none
   * for a session its client does not measure. A budget read that fails or runs long holds the
   * key to nothing: the session is still booked, and its report still debits every budget.
   */
  async findUnreportedCap(
    input: ReserveInput & {
      findAttribution: () => Promise<GatewayRealtimeSessionAttribution>;
      collaborators: Pick<GatewayRealtimeSessionCollaborators, "budgets">;
    },
  ): Promise<UnreportedSessionCap | undefined> {
    const { budgets } = input.collaborators;
    if (!budgets?.resolveApplicableBudgets || !isClientMeteredRealtimeSession(input)) return void 0;
    const endUserId = input.endUserId || null;

    const read = async (): Promise<UnreportedSessionCap | undefined> => {
      const attribution = await input.findAttribution();
      const applicable = await budgets.resolveApplicableBudgets?.({
        organizationId: input.organizationId,
        teamId: attribution.teamId,
        projectId: input.projectId,
        virtualKeyId: input.virtualKeyId,
        principalUserId: attribution.principalUserId,
        endUserId,
      });
      const perEndUser = (applicable ?? []).filter(
        ({ budget }) => budget.scopeType === "ATTRIBUTED_USER",
      );
      const bucketResets =
        perEndUser.length === 0
          ? []
          : await budgets.findBucketBoundaries?.({
              organizationId: input.organizationId,
              budgetIds: perEndUser.map(({ budget }) => budget.id),
            });
      const windows = realtimeUnreportedWindows({
        budgets: applicable ?? [],
        providerKey: input.modelProviderId,
        endUserId,
        bucketResets,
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

  /**
   * Whether a blocking budget on the key's chain is at or past its limit. The ledger is debited
   * a moment after a report is confirmed, so the session's recent reports are counted on top of
   * what it holds. Bounded: a read that fails or runs long answers unknown, never a guess.
   */
  async findBudgetVerdict(params: {
    session: GatewayRealtimeSession;
    attribution: GatewayRealtimeSessionAttribution;
    now: Instant;
    unreportedNanoUsd: number;
    collaborators: GatewayRealtimeSessionCollaborators;
  }): Promise<GatewayRealtimeBudgetVerdict> {
    const { session, collaborators } = params;
    const budgets = collaborators.budgets;
    if (!budgets) return { exceeded: false, unknown: true };

    const read = async (): Promise<GatewayRealtimeBudgetVerdict> => {
      const recentNanoUsd = await collaborators.sessions.sumReportCostSince({
        sessionId: session.id,
        projectId: session.projectId,
        since: params.now.subtract({ milliseconds: REALTIME_LEDGER_LAG_MS }),
      });
      const pendingNanoUsd = recentNanoUsd + params.unreportedNanoUsd;
      const check = await budgets.checkBudget({
        organizationId: session.organizationId,
        teamId: params.attribution.teamId,
        projectId: session.projectId,
        virtualKeyId: session.virtualKeyId,
        principalUserId: params.attribution.principalUserId,
        endUserId: session.endUserId || null,
        projectedCostUsd: (pendingNanoUsd / NANO_USD_PER_USD).toFixed(9),
        providerKey: session.modelProviderId || null,
      });
      const [blocking] = check.blockedBy;

      return blocking
        ? { exceeded: true, scope: blocking.scope, budgetId: blocking.budgetId }
        : { exceeded: false };
    };

    try {
      return await settleWithin({ work: read(), timeoutMs: REALTIME_BUDGET_READ_TIMEOUT_MS });
    } catch (error) {
      logger.warn(
        { error, sessionId: session.id },
        "the budget read for a realtime usage report failed or ran long; the verdict is unknown",
      );

      return { exceeded: false, unknown: true };
    }
  }
}

/** Resolves with `work`, or rejects once `timeoutMs` has passed. */
async function settleWithin<T>({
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
