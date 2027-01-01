import {
  budgetAppliesToProvider,
  type GatewayBudgetDebitRow,
  type GatewayBudgetLedgerStatus,
  type GatewayResolvedBudget,
  ONLINE_EVALUATION_SCOPE,
  onlineEvaluationBudgetId,
} from "@langwatch/gateway-contract";
import { isHandledTransientRefusal } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import type { WriteGatewayDebitsPayload } from "../../../eventing/gateway-debit.intent.ts";
import type { GatewayBudgetSpendRepository } from "../../../repositories/gateway-budget-spend.repository.ts";
import type { GatewayChangeEventsRepository } from "../../../repositories/gateway-change-event.repository.ts";
import { debitedNanoUsdFor } from "../../../rules/gateway-debit.rules.ts";
import { EMPTY_SPEND_USAGE } from "../../../rules/gateway-spend-projection.rules.ts";
import type { GatewayService } from "../../../services/gateway.service.ts";
import type { BudgetChangeEventDedupeService } from "../../budget/services/gateway-budget-change-dedupe.service.ts";
import type { GatewayBudgetCrossingService } from "../../budget/services/gateway-budget-crossing.service.ts";

const logger = createLogger("langwatch:gateway:spend-debits");

/**
 * The sole writer of gateway budget debits: one ledger row per budget a
 * request's outcome applies to, then its crossings, then a BUDGET_UPDATED so
 * the data plane stops enforcing against the spend its cached bundle was built with.
 */
type GatewaySpendDebitCollaborators = Readonly<{
  budgets: Pick<GatewayService, "resolveApplicableBudgets">;
  spend: Pick<GatewayBudgetSpendRepository, "insertDebitsForBudgets">;
  dedupe: BudgetChangeEventDedupeService;
  changes: Pick<GatewayChangeEventsRepository, "append">;
  crossings: Pick<GatewayBudgetCrossingService, "detect">;
}>;

export class GatewaySpendDebitService {
  private constructor(private readonly collaborators: GatewaySpendDebitCollaborators) {}

  static create(collaborators: GatewaySpendDebitCollaborators): GatewaySpendDebitService {
    return new GatewaySpendDebitService(collaborators);
  }

  async write(payload: WriteGatewayDebitsPayload): Promise<void> {
    const providerKey = payload.model_provider_id || null;
    const applicable = await this.collaborators.budgets.resolveApplicableBudgets({
      organizationId: payload.organization_id,
      teamId: payload.team_id || null,
      projectId: payload.project_id,
      virtualKeyId: payload.virtual_key_id,
      principalUserId: payload.principal_user_id || null,
      endUserId: payload.end_user_id || null,
    });
    const budgets = applicable.filter(({ budget }) => budgetAppliesToProvider(budget, providerKey));
    const rows = [
      ...this.debitRows(payload, budgets, providerKey),
      ...this.onlineEvaluationRow(payload, providerKey),
    ];
    if (rows.length === 0) return;

    try {
      await this.collaborators.spend.insertDebitsForBudgets(rows);
    } catch (error) {
      const fields = {
        projectId: payload.project_id,
        gatewayRequestId: payload.gateway_request_id,
        error,
      };
      // A transient refusal (ClickHouse busy) is the outbox retry's to absorb, so it warns.
      if (isHandledTransientRefusal(error)) {
        logger.warn(fields, "gateway budget debits refused for now; the outbox retries");
      } else {
        logger.error(fields, "failed to write gateway budget debits");
      }
      // Rethrown for the outbox retry: a lost debit under-enforces the cap.
      throw error;
    }
    if (budgets.length === 0) return;

    // Throws for the outbox retry too: the insert skips a budget the request
    // already debited, so a re-drive writes nothing twice.
    await this.collaborators.crossings.detect({
      tenantId: payload.project_id,
      organizationId: payload.organization_id,
      budgets,
    });

    await this.announce(payload, budgets);
  }

  /**
   * Best effort: the rows already landed, and a missed eviction costs freshness
   * until the bundle TTL, never correctness. A blocking budget is never held
   * back by the dedupe window, so enforcement never waits on it.
   */
  private async announce(
    payload: WriteGatewayDebitsPayload,
    budgets: GatewayResolvedBudget[],
  ): Promise<void> {
    try {
      const blocks = budgets.some(({ budget }) => budget.onBreach === "BLOCK");
      if (
        !blocks &&
        !(await this.collaborators.dedupe.shouldEmit({ projectId: payload.project_id }))
      )
        return;
      await this.collaborators.changes.append({
        organizationId: payload.organization_id,
        projectId: payload.project_id,
        kind: "BUDGET_UPDATED",
        payload: {
          gatewayRequestId: payload.gateway_request_id,
          virtualKeyId: payload.virtual_key_id,
          budgetIds: budgets.map(({ budget }) => budget.id),
        },
      });
    } catch (error) {
      logger.warn(
        {
          projectId: payload.project_id,
          virtualKeyId: payload.virtual_key_id,
          gatewayRequestId: payload.gateway_request_id,
          error,
        },
        "failed to emit BUDGET_UPDATED change event after debiting",
      );
    }
  }

  private ledgerStatus(payload: WriteGatewayDebitsPayload): GatewayBudgetLedgerStatus {
    if (payload.status === "confirmed") return "SUCCESS";
    return payload.error_type === "guardrail_blocked" ? "BLOCKED_BY_GUARDRAIL" : "PROVIDER_ERROR";
  }

  private debitRows(
    payload: WriteGatewayDebitsPayload,
    budgets: GatewayResolvedBudget[],
    providerKey: string | null,
  ): GatewayBudgetDebitRow[] {
    return budgets.map(({ budget, bucketScopeId }) => ({
      ...this.debitOf(payload, providerKey),
      amountNanoUsd: debitedNanoUsdFor({ payload, budget }),
      budgetId: budget.id,
      scope: budget.scopeType,
      scopeId: bucketScopeId,
      window: budget.window,
    }));
  }

  /** The evaluation's own UTC day, charged with or without a cap so a new cap counts it. */
  private onlineEvaluationRow(
    payload: WriteGatewayDebitsPayload,
    providerKey: string | null,
  ): GatewayBudgetDebitRow[] {
    const onlineEvaluationId = payload.online_evaluation_id;
    if (!onlineEvaluationId) return [];
    return [
      {
        ...this.debitOf(payload, providerKey),
        budgetId: onlineEvaluationBudgetId(onlineEvaluationId),
        scope: ONLINE_EVALUATION_SCOPE,
        scopeId: onlineEvaluationId,
        window: "DAY",
      },
    ];
  }

  /** What every row of one request shares, whichever budget it is charged to. */
  private debitOf(
    payload: WriteGatewayDebitsPayload,
    providerKey: string | null,
  ): Omit<GatewayBudgetDebitRow, "budgetId" | "scope" | "scopeId" | "window"> {
    const usage = payload.usage ?? EMPTY_SPEND_USAGE;
    return {
      tenantId: payload.project_id,
      virtualKeyId: payload.virtual_key_id,
      providerKey,
      gatewayRequestId: payload.gateway_request_id,
      amountNanoUsd: payload.cost_nano_usd,
      tokensInput: usage.input_tokens,
      tokensOutput: usage.output_tokens,
      tokensCacheRead: usage.cache_read_input_tokens,
      tokensCacheWrite: usage.cache_creation_input_tokens,
      model: payload.model || "unknown",
      durationMs: payload.duration_ms,
      status: this.ledgerStatus(payload),
      occurredAt: Temporal.Instant.fromEpochMilliseconds(payload.occurred_at),
    };
  }
}
