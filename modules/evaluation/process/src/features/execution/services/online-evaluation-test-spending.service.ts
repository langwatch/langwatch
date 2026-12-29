import {
  type OnlineEvaluationReader,
  OnlineEvaluationTestBudgetSpentError,
  OnlineEvaluationTestLimitRequiredError,
  OnlineEvaluationTestLimitTooLowError,
} from "@langwatch/evaluation-contract";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { estimateInputOf } from "../../../rules/evaluation-backfill-price.rules.ts";
import { draftReadsByConversation } from "../../../rules/evaluation-draft-test.rules.ts";
import {
  testCanCostMoney,
  testCostIsReadable,
} from "../../../rules/online-evaluation-test-spending.rules.ts";
import type { ConfiguredJudge } from "../../../services/evaluation-configured-judge.service.ts";
import type { OnlineEvaluationEstimateService } from "../../estimate/services/online-evaluation-estimate.service.ts";
import { DRAFT_MONITOR_ID } from "./evaluation-verdict-run.service.ts";
import { OnlineEvaluationSpendingGate } from "./online-evaluation-spending-gate.service.ts";
import type { OnlineEvaluationTestScope } from "./online-evaluation-test-subject.service.ts";

const logger = createLogger("langwatch:evaluation:online-evaluation-test-spending");

type OnlineEvaluationTestSpendingDeps = Readonly<{
  budgets: Pick<EvaluationProviderSpend, "checkOnlineEvaluationBudget">;
  estimates: Pick<OnlineEvaluationEstimateService, "estimate" | "isCallCostKnown">;
}>;

type Asked = Readonly<{
  projectId: string;
  monitorId: string | undefined;
  judge: ConfiguredJudge;
  limitUsd: number | undefined;
}>;

type Request = Asked &
  Readonly<{
    /** What the query reads, for the price of one call; left out for a dataset's rows. */
    scope?: OnlineEvaluationTestScope | undefined;
    by: OnlineEvaluationReader;
    closed?: AbortSignal | undefined;
  }>;

export type OnlineEvaluationTestLimit =
  | Readonly<{ isPaid: false }>
  | Readonly<{ isPaid: true; limitUsd: number; isCostReadable: boolean }>;

/** The gate a test's calls go through, and the limit it was given. */
export type OnlineEvaluationTestAllowance = Readonly<{
  gate: OnlineEvaluationSpendingGate;
  limit: OnlineEvaluationTestLimit;
}>;

/**
 * Decides whether a test over an API key may spend: it names a limit, the limit covers a call and
 * no budget blocks. Asked before any trace is read.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
export class OnlineEvaluationTestSpendingService {
  static create(deps: OnlineEvaluationTestSpendingDeps): OnlineEvaluationTestSpendingService {
    return new OnlineEvaluationTestSpendingService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationTestSpendingDeps) {}

  /** Whether a run can cost money, and then the limit it was given, once no budget blocks it. */
  async limitOf(request: Asked): Promise<OnlineEvaluationTestLimit> {
    const { judge, limitUsd } = request;
    const { evaluatorType } = judge.resolved;
    if (!testCanCostMoney({ evaluatorType, engine: judge.engine })) return { isPaid: false };
    if (limitUsd === undefined) throw new OnlineEvaluationTestLimitRequiredError();
    await this.assertBudgetsLeft(request);
    return { isPaid: true, limitUsd, isCostReadable: await this.isCostReadable(request) };
  }

  /** Whether the calls say what they cost, by the kind of judge and by the model it runs on. */
  private async isCostReadable({ projectId, judge }: Asked): Promise<boolean> {
    const { engine, resolved } = judge;
    if (!testCostIsReadable({ evaluatorType: resolved.evaluatorType, engine })) return false;
    const priced = estimateInputOf({
      monitor: { projectId },
      query: "",
      byConversation: false,
      ...judge,
    });
    return this.deps.estimates.isCallCostKnown({ projectId, engine: priced.engine });
  }

  async allow(request: Request): Promise<OnlineEvaluationTestAllowance> {
    const { closed } = request;
    const limit = await this.limitOf(request);
    if (!limit.isPaid) {
      const gate = OnlineEvaluationSpendingGate.create({
        limitUsd: null,
        costPerCallUsd: null,
        isCostReadable: true,
        closed,
      });
      return { gate, limit };
    }
    const { limitUsd, isCostReadable } = limit;
    const costPerCallUsd = await this.priceOf(request);
    if (costPerCallUsd !== null && costPerCallUsd > limitUsd) {
      throw new OnlineEvaluationTestLimitTooLowError({ limitUsd, costPerCallUsd });
    }
    return {
      gate: OnlineEvaluationSpendingGate.create({
        limitUsd,
        costPerCallUsd,
        isCostReadable,
        closed,
      }),
      limit,
    };
  }

  /** Refuses while a budget that blocks is spent, for each model the judge names. */
  private async assertBudgetsLeft({ projectId, monitorId, judge }: Asked): Promise<void> {
    for (const model of judgeModelsOf(judge.settings)) {
      const asked = { projectId, monitorId, model };
      if ((await this.budgetOf(asked)).decision !== "stop") continue;
      // The reading may be older than a raise, so a refusal is read again now.
      const latest = await this.budgetOf({ ...asked, isFresh: true });
      if (latest.decision !== "stop") continue;
      const { budget, resumesAt } = latest.stop;
      throw new OnlineEvaluationTestBudgetSpentError({
        budgetName: budget.kind === "budget" ? budget.name : "daily cap",
        resumesAt:
          resumesAt === null ? null : Temporal.Instant.fromEpochMilliseconds(resumesAt).toString(),
      });
    }
  }

  /** Budgets that cannot be read let the test go on, as they do for an online run. */
  private async budgetOf({
    projectId,
    monitorId = DRAFT_MONITOR_ID,
    model,
    isFresh,
  }: {
    projectId: string;
    monitorId: string | undefined;
    model: string | undefined;
    isFresh?: boolean;
  }): Promise<OnlineEvaluationBudgetCheck> {
    try {
      return await this.deps.budgets.checkOnlineEvaluationBudget({
        projectId,
        onlineEvaluationId: monitorId,
        dailyCapUsd: null,
        model,
        ...(isFresh ? { isFresh } : {}),
      });
    } catch (error) {
      logger.warn({ projectId, error }, "The budgets of a test could not be asked; it goes ahead");
      return { decision: "unreadable" };
    }
  }

  /** What one call is expected to cost; null when nothing prices it. */
  private async priceOf({ projectId, judge, scope, by }: Request): Promise<number | null> {
    if (scope === undefined) return null;
    const { query, level } = scope;
    const input = estimateInputOf({
      monitor: { projectId },
      query,
      byConversation: draftReadsByConversation({ level, query }),
      ...judge,
    });
    if (!["llm_judge", "decision", "pii"].includes(input.engine.kind)) return null;
    try {
      const estimate = await this.deps.estimates.estimate(input, by);
      const priceUsd = estimate.valid ? estimate.costPerCallUsd : null;
      return priceUsd !== null && priceUsd > 0 ? priceUsd : null;
    } catch (error) {
      logger.warn({ projectId, error }, "A test's judge call could not be priced");
      return null;
    }
  }
}

/** The provider-prefixed models the judge calls; one undefined when its settings name none. */
function judgeModelsOf(settings: ConfiguredJudge["settings"]): (string | undefined)[] {
  const named = [settings?.model, settings?.embeddings_model].flatMap((model) =>
    typeof model === "string" && model.includes("/") ? [model] : [],
  );
  return named.length === 0 ? [undefined] : [...new Set(named)];
}
