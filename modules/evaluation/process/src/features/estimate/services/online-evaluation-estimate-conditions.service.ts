/**
 * How many of an estimate's matches meet the conditions the draft kept from its earlier setup,
 * checked as a live run checks them after its query matched (ADR-274).
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import type { OnlineEvaluationEstimateInput } from "@langwatch/evaluation-contract";
import { holdsQueryOnlyPrecondition } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import { z } from "zod";

import { refuseRestrictedConditions } from "../../../rules/evaluation-restricted-conditions.rules.ts";
import {
  DRAFT_PRECONDITION_SCAN,
  type EvaluationDraftPreconditionService,
} from "../../execution/services/evaluation-draft-precondition.service.ts";
import {
  ESTIMATE_COUNT_TTL_SECONDS,
  estimateCacheKey,
  matchStatement,
} from "../rules/online-evaluation-estimate.rules.ts";
import type { OnlineEvaluationEstimateCacheService } from "./online-evaluation-estimate-cache.service.ts";
import type {
  EstimateRun,
  OnlineEvaluationEstimateReadService,
} from "./online-evaluation-estimate-read.service.ts";

const metSchema = z.object({ met: z.number().min(0), checked: z.number().min(0) });

type EstimateConditionsDeps = Readonly<{
  /** Which matches the draft's kept conditions let through, as a live run decides it. */
  preconditions: Pick<EvaluationDraftPreconditionService, "pickInTime">;
  cache: OnlineEvaluationEstimateCacheService;
  reads: OnlineEvaluationEstimateReadService;
}>;

export class OnlineEvaluationEstimateConditionsService {
  static create(deps: EstimateConditionsDeps): OnlineEvaluationEstimateConditionsService {
    return new OnlineEvaluationEstimateConditionsService(deps);
  }

  private constructor(private readonly deps: EstimateConditionsDeps) {}

  /** Refuses a draft whose conditions a rule restricts, before any trace is counted. */
  refuseRestricted({
    run,
    preconditions = [],
  }: {
    run: EstimateRun;
    preconditions: OnlineEvaluationEstimateInput["preconditions"];
  }): void {
    if (run.judgedLevel === "batch") return;
    refuseRestrictedConditions({ preconditions, protections: run.caller.protections });
  }

  /**
   * How many of the first matches meet the draft's kept conditions: ids are random, so past the
   * scan they stand for the rest. A batch item is judged without the conditions (ADR-274).
   */
  async countMet({
    run,
    counted,
    preconditions = [],
  }: {
    run: EstimateRun;
    counted: Readonly<{ count: number; start: string; end: string; days: number }>;
    preconditions: OnlineEvaluationEstimateInput["preconditions"];
  }): Promise<z.infer<typeof metSchema>> {
    if (run.judgedLevel === "batch") return { met: 0, checked: 0 };
    if (preconditions.length === 0 || counted.count === 0) return { met: 0, checked: 0 };
    if (holdsQueryOnlyPrecondition(preconditions)) return { met: 0, checked: counted.count };
    const { cache, reads } = this.deps;
    const key = estimateCacheKey([
      "met",
      run.projectId,
      run.viewer,
      `${run.level}:${run.view}`,
      counted.days,
      run.conditions,
      preconditions,
    ]);
    const cached = metSchema.safeParse(await cache.find(key));
    if (cached.success) return cached.data;
    const traceIds = await reads.firstTraceIds({
      run,
      // The rows counted: a conversation answers by the one trace its row names.
      sql: matchStatement({ conditions: run.conditions, level: run.level, view: run.view }),
      window: {
        start: Temporal.Instant.from(counted.start),
        end: Temporal.Instant.from(counted.end),
      },
      limit: DRAFT_PRECONDITION_SCAN,
    });
    const { ids, checked } = await this.deps.preconditions.pickInTime({
      projectId: run.projectId,
      preconditions,
      protections: run.caller.protections,
      traceIds,
    });
    const value = { met: ids.length, checked };
    await cache.save({ key, value, ttlSeconds: ESTIMATE_COUNT_TTL_SECONDS });
    return value;
  }
}
