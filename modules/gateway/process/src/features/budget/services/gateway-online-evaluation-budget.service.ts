import {
  budgetAppliesToProvider,
  type OnlineEvaluationBudgetCheck,
  type OnlineEvaluationBudgetCheckInput,
} from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { type Instant, nowInstant } from "@langwatch/time";

import type { GatewayBudgetSpendRepository } from "../../../repositories/gateway-budget-spend.repository.ts";
import {
  type BudgetStanding,
  budgetSpendTargetOf,
  budgetStandingOf,
  dailyCapStandingOf,
  onlineEvaluationDayTarget,
  onlineEvaluationDecisionOf,
} from "../../../rules/online-evaluation-budget.rules.ts";
import type { GatewayServingProviderService } from "../../../services/gateway-serving-provider.service.ts";
import type { GatewayService } from "../../../services/gateway.service.ts";
import { BudgetReadingCacheService } from "./budget-reading-cache.service.ts";

type BudgetLedger = Pick<GatewayBudgetSpendRepository, "findSpendForTargetsAcrossTenants">;

type OnlineEvaluationBudgetDeps = Readonly<{
  projects: Pick<ProjectApi, "findWithTeam">;
  budgets: Pick<GatewayService, "resolveApplicableBudgets" | "listSpendTenantIds">;
  servingProviders: Pick<GatewayServingProviderService, "servingProviderId">;
  /** Absent where the deployment has no spend source: nothing is then ever stopped. */
  spend: BudgetLedger | undefined;
  clock?: () => Instant;
  logger?: Pick<Logger, "warn">;
}>;

/**
 * The check a virtual key's request gets, asked in process before an online evaluation's judge
 * call. A ledger that cannot be read leaves the last reading deciding. ADR-275.
 * Spec: modules/gateway/specs/online-evaluation-budget-check.feature
 */
export class GatewayOnlineEvaluationBudgetService {
  readonly #readings = BudgetReadingCacheService.create();
  readonly #logger: Pick<Logger, "warn">;

  static create(deps: OnlineEvaluationBudgetDeps): GatewayOnlineEvaluationBudgetService {
    return new GatewayOnlineEvaluationBudgetService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationBudgetDeps) {
    this.#logger = deps.logger ?? createLogger("langwatch:gateway:online-evaluation-budget");
  }

  async check(input: OnlineEvaluationBudgetCheckInput): Promise<OnlineEvaluationBudgetCheck> {
    const { spend } = this.deps;
    if (!spend) return { decision: "allow" };
    // The budgets are read once per project and model, not once per evaluation.
    const [day, budgets] = await Promise.all([
      this.standingsOf({
        input,
        key: `day:${input.projectId}:${input.onlineEvaluationId}:${input.dailyCapUsd}`,
        load: () => this.readDay({ input, spend }),
      }),
      this.standingsOf({
        input,
        key: `budgets:${input.projectId}:${input.model ?? ""}`,
        load: () => this.readBudgets({ input, spend }),
      }),
    ]);
    const decided = onlineEvaluationDecisionOf({
      standings: [...(day ?? []), ...(budgets ?? [])],
      now: this.now().epochMilliseconds,
    });
    if (day && budgets) return decided;
    return decided.decision === "stop"
      ? { ...decided, isPartial: true }
      : { decision: "unreadable" };
  }

  /** A young reading, else the last one; undefined when there is none, or a fresh one was asked. */
  private async standingsOf({
    input,
    key,
    load,
  }: {
    input: OnlineEvaluationBudgetCheckInput;
    key: string;
    load: () => Promise<readonly BudgetStanding[]>;
  }): Promise<readonly BudgetStanding[] | undefined> {
    try {
      const now = this.now().epochMilliseconds;
      return await this.#readings.read({ key, now, isFresh: input.isFresh, load });
    } catch (error) {
      const [last] = input.isFresh ? [] : this.#readings.findLast(key);
      this.#logger.warn(
        { projectId: input.projectId, onlineEvaluationId: input.onlineEvaluationId, error },
        last
          ? "The budget ledger could not be read; the last reading decides"
          : "The budget ledger could not be read and there is no earlier reading; the run goes ahead",
      );
      return last;
    }
  }

  private async readDay({
    input: { projectId, onlineEvaluationId, dailyCapUsd },
    spend,
  }: {
    input: OnlineEvaluationBudgetCheckInput;
    spend: BudgetLedger;
  }): Promise<readonly BudgetStanding[]> {
    if (dailyCapUsd === null) return [];
    const now = this.now();
    const target = onlineEvaluationDayTarget(onlineEvaluationId);
    const spends = await spend.findSpendForTargetsAcrossTenants([projectId], [target], now);
    return [dailyCapStandingOf({ dailyCapUsd, spends, now })];
  }

  /** Every blocking budget that covers the project's judge calls, and what is spent on each. */
  private async readBudgets({
    input: { projectId, model },
    spend,
  }: {
    input: OnlineEvaluationBudgetCheckInput;
    spend: BudgetLedger;
  }): Promise<readonly BudgetStanding[]> {
    const now = this.now();
    const project = await this.deps.projects.findWithTeam(projectId);
    if (!project) throw new Error(`project ${projectId} has no team`);
    const { organizationId } = project.team;
    const applicable = await this.deps.budgets.resolveApplicableBudgets({
      organizationId,
      teamId: project.team.id,
      projectId,
      virtualKeyId: "",
      principalUserId: null,
      endUserId: null,
    });
    const blocking = applicable.filter(({ budget }) => budget.onBreach === "BLOCK");
    const servingProviderId =
      model && blocking.some(({ budget }) => budget.providerKey)
        ? await this.deps.servingProviders.servingProviderId({ projectId, model })
        : null;
    const covering = blocking.filter(({ budget }) =>
      budgetAppliesToProvider(budget, servingProviderId),
    );
    if (covering.length === 0) return [];
    const spends = await spend.findSpendForTargetsAcrossTenants(
      await this.deps.budgets.listSpendTenantIds(organizationId),
      covering.map((resolved) => budgetSpendTargetOf({ resolved, now })),
      now,
    );
    return covering.map(({ budget }) => budgetStandingOf({ budget, spends, now }));
  }

  private now(): Instant {
    return (this.deps.clock ?? nowInstant)();
  }
}
