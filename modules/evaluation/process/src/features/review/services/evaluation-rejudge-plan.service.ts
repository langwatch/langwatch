/**
 * Which model judges an online evaluation's results again, and about what a day of that costs
 * (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-daily-checks.feature
 */
import { REJUDGE_RESULTS_PER_DAY } from "@langwatch/evaluation-contract";
import {
  customRateAttributesOf,
  findLangWatchHostedModel,
  isDecisionModelId,
  isLangWatchJudgeModelId,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_FEATURE_KEY,
  LANGWATCH_JUDGE_MODEL_ID,
  type ModelCostRate,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";

import type { OnlineEvaluationResultsRepository } from "../../../repositories/online-evaluation-results.repository.ts";
import {
  REJUDGE_AGREEMENT_DAYS,
  REJUDGE_TYPICAL_INPUT_TOKENS,
  REJUDGE_TYPICAL_OUTPUT_TOKENS,
} from "../../../rules/evaluation-daily-check.rules.ts";
import { judgeModelOf } from "../../../rules/online-evaluation-budget.rules.ts";
import type { OnlineEvaluationEstimateRatesService } from "../../estimate/services/online-evaluation-estimate-rates.service.ts";
import { EvaluatorSettingsService } from "../../evaluators/services/evaluator-settings.service.ts";
import type { EvaluationModelCascadeService } from "../../execution/services/evaluation-model-cascade.service.ts";
import type { EvaluationSettingsRecoverySwitchService } from "../../execution/services/evaluation-settings-recovery-switch.service.ts";

const DAY_MS = 86_400_000;
const DEFAULT_MODEL_FEATURE_KEY = "evaluator.create_default";

type EvaluationRejudgePlanDeps = Readonly<{
  models: Pick<EvaluationModelCascadeService, "findModelToCall">;
  modelProviders: Pick<ModelProviderApi, "estimateCost">;
  rates: Pick<OnlineEvaluationEstimateRatesService, "readRates">;
  results: Pick<OnlineEvaluationResultsRepository, "findBuckets">;
  settingsRecovery: Pick<EvaluationSettingsRecoverySwitchService, "isDisabled">;
}>;

/** The call each model's reading is priced on. */
const PRICED_INPUT_TOKENS = 1_000;

type Call = Readonly<{ promptTokens: number; completionTokens: number }>;

/**
 * What a stronger model must cost more than, in USD per 1M input tokens, where LangWatch's own
 * judge judges. Not its listed price: a cheaper one would start judging again on small default
 * models, which the project pays for.
 */
const HOSTED_JUDGE_FLOOR_USD_PER_1M: Readonly<Record<string, number>> = {
  [LANGWATCH_EVALS_MODEL_ID]: 0.37,
  [LANGWATCH_JUDGE_MODEL_ID]: 0.24,
};

/** What the same call is compared at on LangWatch's own models; 0 for any other. */
function hostedInputPriceOf(model: string): number {
  const listed = findLangWatchHostedModel(model)?.listedPrice;
  const usdPer1M =
    HOSTED_JUDGE_FLOOR_USD_PER_1M[model] ?? (listed?.unit === "tokens" ? listed.inputUsdPer1M : 0);
  return (usdPer1M * PRICED_INPUT_TOKENS) / 1_000_000;
}

export class EvaluationRejudgePlanService {
  static create(deps: EvaluationRejudgePlanDeps): EvaluationRejudgePlanService {
    return new EvaluationRejudgePlanService(deps, EvaluatorSettingsService.create());
  }

  private constructor(
    private readonly deps: EvaluationRejudgePlanDeps,
    private readonly settings: EvaluatorSettingsService,
  ) {}

  /**
   * The project's default Judge model, else its Default model: the first that costs more to read
   * than the judge's own. None when neither does, or a price is not known.
   */
  async findStrongerModels(monitor: MonitorWithEvaluator): Promise<string[]> {
    const { projectId } = monitor;
    const defaults = await Promise.all(
      [LANGWATCH_JUDGE_FEATURE_KEY, DEFAULT_MODEL_FEATURE_KEY].map((featureKey) =>
        this.deps.models.findModelToCall({ projectId, featureKey }),
      ),
    );
    const own = (await this.judgeModel(monitor)) ?? defaults[1];
    if (!own) return [];
    const floor = (await this.inputPrice({ projectId, model: own })) || hostedInputPriceOf(own);
    // A decision model only picks an answer, so one without a price is still the small one.
    if (floor === 0 && !isDecisionModelId(own)) return [];
    for (const model of defaults) {
      if (!model || model === own) continue;
      if (isDecisionModelId(model) || isLangWatchJudgeModelId(model)) continue;
      if ((await this.inputPrice({ projectId, model })) > floor) return [model];
    }
    return [];
  }

  /** About what a day costs: a full sample of calls as long as recent ones; 0 when unknown. */
  async costPerDayUsd({
    monitor,
    model,
    nowMs,
  }: {
    monitor: MonitorWithEvaluator;
    model: string;
    nowMs: number;
  }): Promise<number> {
    const buckets = await this.deps.results.findBuckets({
      tenantId: monitor.projectId,
      monitorIds: [monitor.id],
      startMs: nowMs - REJUDGE_AGREEMENT_DAYS * DAY_MS,
      endMs: nowMs + 1,
      granularity: "day",
      timeZone: "UTC",
      byVersion: false,
    });
    const tokens = buckets.reduce((sum, bucket) => sum + bucket.judgeInputTokens, 0);
    const judged = buckets.reduce(
      (sum, { runs, errors, skipped }) => sum + runs - errors - skipped,
      0,
    );
    const promptTokens =
      tokens > 0 && judged > 0 ? Math.ceil(tokens / judged) : REJUDGE_TYPICAL_INPUT_TOKENS;
    const call = { promptTokens, completionTokens: REJUDGE_TYPICAL_OUTPUT_TOKENS };
    const price = await this.priceOf({ projectId: monitor.projectId, model, call });
    return price * REJUDGE_RESULTS_PER_DAY;
  }

  private async judgeModel(monitor: MonitorWithEvaluator): Promise<string | undefined> {
    const { settings } = this.settings.resolve({
      config: monitor.evaluator?.config as Record<string, unknown> | null,
      parameters: monitor.parameters as Record<string, unknown> | null,
      evaluatorRecordType: monitor.evaluator?.type,
      recoveryDisabled: await this.deps.settingsRecovery.isDisabled(),
    });
    return judgeModelOf(settings).model;
  }

  private inputPrice({ projectId, model }: { projectId: string; model: string }): Promise<number> {
    return this.priceOf({
      projectId,
      model,
      call: { promptTokens: PRICED_INPUT_TOKENS, completionTokens: 0 },
    });
  }

  /** One call at the project's own rate for the model, else the catalogue's; 0 when unknown. */
  private async priceOf({
    projectId,
    model,
    call,
  }: {
    projectId: string;
    model: string;
    call: Call;
  }): Promise<number> {
    const read = await this.deps.rates.readRates({ projectId, model });
    if (!read.readable) return 0;
    const priced = this.priceAt({ model, call, rates: read.rates });
    // A rule pricing the call below 0 is ignored, as the call ignores it.
    return priced < 0 ? this.priceAt({ model, call, rates: [] }) : priced;
  }

  private priceAt({
    model,
    call,
    rates,
  }: {
    model: string;
    call: Call;
    rates: readonly ModelCostRate[];
  }): number {
    const attrs = customRateAttributesOf({ model, rates });
    return this.deps.modelProviders.estimateCost({ attrs, model, ...call });
  }
}
