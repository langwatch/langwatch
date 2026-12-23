import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetCheckInput,
} from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { type Instant, nowInstant } from "@langwatch/time";

import type { GatewayBudgetSpendRepository } from "../../../repositories/gateway-budget-spend.repository.ts";
import {
  budgetSpendTargetOf,
  onlineEvaluationDayTarget,
  onlineEvaluationReadingOf,
  type OnlineEvaluationBudgetReading,
  onlineEvaluationStopsOf,
} from "../../../rules/online-evaluation-budget.rules.ts";
import type { GatewayService } from "../../../services/gateway.service.ts";

/** How old a ledger reading may be, as a virtual key's bundle allows. */
const READING_MAX_AGE_MS = 10_000;
/** How many evaluations' readings one process keeps; the oldest goes first. */
const READINGS_KEPT = 5_000;

type OnlineEvaluationBudgetDeps = Readonly<{
  projects: Pick<ProjectApi, "findWithTeam">;
  budgets: Pick<GatewayService, "resolveApplicableBudgets" | "listSpendTenantIds">;
  /** Absent where the deployment has no spend source: nothing is then ever stopped. */
  spend: Pick<GatewayBudgetSpendRepository, "findSpendForTargetsAcrossTenants"> | undefined;
  clock?: () => Instant;
  maxAgeMs?: number;
  logger?: Pick<Logger, "warn">;
}>;

/**
 * The check a virtual key's request gets, asked in process before an online evaluation's judge
 * call. A ledger that cannot be read leaves the last reading deciding. ADR-275.
 * Spec: modules/gateway/specs/online-evaluation-budget-check.feature
 */
export class GatewayOnlineEvaluationBudgetService {
  readonly #readings = new Map<string, OnlineEvaluationBudgetReading>();
  readonly #refreshes = new Map<string, Promise<OnlineEvaluationBudgetReading>>();
  readonly #logger: Pick<Logger, "warn">;

  static create(deps: OnlineEvaluationBudgetDeps): GatewayOnlineEvaluationBudgetService {
    return new GatewayOnlineEvaluationBudgetService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationBudgetDeps) {
    this.#logger = deps.logger ?? createLogger("langwatch:gateway:online-evaluation-budget");
  }

  async check(input: OnlineEvaluationBudgetCheckInput): Promise<OnlineEvaluationBudgetCheck> {
    if (!this.deps.spend) return { decision: "allow" };
    const reading = await this.readingOf(input);
    if (!reading) return { decision: "unreadable" };
    const [stop] = onlineEvaluationStopsOf({
      reading,
      dailyCapUsd: input.dailyCapUsd,
      now: this.now().epochMilliseconds,
    });
    return stop ? { decision: "stop", stop } : { decision: "allow" };
  }

  /** A fresh enough reading, else a new one, else the last; undefined when there was never one. */
  private async readingOf(
    input: OnlineEvaluationBudgetCheckInput,
  ): Promise<OnlineEvaluationBudgetReading | undefined> {
    const key = `${input.projectId}:${input.onlineEvaluationId}`;
    const kept = this.#readings.get(key);
    const maxAgeMs = this.deps.maxAgeMs ?? READING_MAX_AGE_MS;
    if (kept && this.now().epochMilliseconds - kept.readAt < maxAgeMs) return kept;
    try {
      return await this.refresh({ key, input });
    } catch (error) {
      this.#logger.warn(
        { projectId: input.projectId, onlineEvaluationId: input.onlineEvaluationId, error },
        kept
          ? "The budget ledger could not be read; the last reading decides"
          : "The budget ledger could not be read and there is no earlier reading; the run goes ahead",
      );
      return kept;
    }
  }

  /** One read at a time per evaluation, shared by every call that waits on it. */
  private refresh({
    key,
    input,
  }: {
    key: string;
    input: OnlineEvaluationBudgetCheckInput;
  }): Promise<OnlineEvaluationBudgetReading> {
    const running = this.#refreshes.get(key);
    if (running) return running;
    const refresh = this.read(input)
      .then((reading) => {
        this.keep({ key, reading });
        return reading;
      })
      .finally(() => this.#refreshes.delete(key));
    this.#refreshes.set(key, refresh);
    return refresh;
  }

  private keep({ key, reading }: { key: string; reading: OnlineEvaluationBudgetReading }): void {
    this.#readings.delete(key);
    this.#readings.set(key, reading);
    const [oldest] = this.#readings.keys();
    if (this.#readings.size > READINGS_KEPT && oldest !== undefined) this.#readings.delete(oldest);
  }

  private async read({
    projectId,
    onlineEvaluationId,
  }: OnlineEvaluationBudgetCheckInput): Promise<OnlineEvaluationBudgetReading> {
    const now = this.now();
    const project = await this.deps.projects.findWithTeam(projectId);
    if (!project) throw new Error(`project ${projectId} has no team`);
    const { organizationId } = project.team;
    const [tenantIds, applicable] = await Promise.all([
      this.deps.budgets.listSpendTenantIds(organizationId),
      this.deps.budgets.resolveApplicableBudgets({
        organizationId,
        teamId: project.team.id,
        projectId,
        virtualKeyId: "",
        principalUserId: null,
        endUserId: null,
      }),
    ]);
    // A budget for one provider needs the call's provider row, which only its ledger row names.
    const blocking = applicable.filter(
      ({ budget }) => budget.onBreach === "BLOCK" && !budget.providerKey,
    );
    const spends = await this.deps.spend!.findSpendForTargetsAcrossTenants(
      tenantIds,
      [
        onlineEvaluationDayTarget(onlineEvaluationId),
        ...blocking.map(({ budget, bucketScopeId }) =>
          budgetSpendTargetOf({ budget, bucketScopeId, now }),
        ),
      ],
      now,
    );
    return onlineEvaluationReadingOf({
      onlineEvaluationId,
      budgets: blocking.map(({ budget }) => budget),
      spends,
      now,
    });
  }

  private now(): Instant {
    return (this.deps.clock ?? nowInstant)();
  }
}
