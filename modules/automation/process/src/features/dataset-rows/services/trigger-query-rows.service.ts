import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  matchesTriggerEvaluationRow,
  type TriggerMatchPlan,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { DispatchError } from "@langwatch/eventing";

import { TRIGGER_MICROBATCH_WINDOW_LEAD_MS } from "../../../rules/automation-microbatch.rules.ts";
import {
  datasetCellsOf,
  deriveRowEvaluationId,
  selectedRowsOfTrace,
  type TriggerDatasetCell,
  withEvaluationVariables,
} from "../../../rules/trigger-dataset-row.rules.ts";
import { triggerEvaluationRowOfRun } from "../../../rules/trigger-evaluation-row.rules.ts";

type QueryRowsAnalytics = Pick<
  AnalyticsApi,
  | "resolveApiKeyRunCaller"
  | "resolveProjectProtections"
  | "assertLangWatchQLWithinBounds"
  | "validateLangWatchQL"
  | "hydrateLangWatchQLTextPage"
>;
type QueryRowsEvaluations = Pick<EvaluationApi, "resolveRunInputs" | "findRunsByTraceId">;

/**
 * The dataset rows a rows statement gives one matched trace: the statement read as the project for
 * that trace alone, an evaluation's variables from its inputs. Spec: trigger-dataset-rows.feature.
 */
export class TriggerQueryRowsService {
  private constructor(
    private readonly deps: Readonly<{
      analytics: QueryRowsAnalytics;
      evaluations: QueryRowsEvaluations;
    }>,
  ) {}

  static create(deps: {
    analytics: QueryRowsAnalytics;
    evaluations: QueryRowsEvaluations;
  }): TriggerQueryRowsService {
    return new TriggerQueryRowsService(deps);
  }

  async findSelectedRows(input: {
    trigger: Pick<TriggerSummary, "query" | "matchPlan">;
    tenantId: string;
    traceId: string;
    occurredAtMs: number;
  }): Promise<Record<string, TriggerDatasetCell>[]> {
    const sql = input.trigger.query ?? "";
    const rows = selectedRowsOfTrace({ rows: await this.readPage({ ...input, sql }), ...input });
    const plan = input.trigger.matchPlan;
    if (plan?.subject !== "evaluations") return rows.map(datasetCellsOf);
    const unselected = rows.some((row) => deriveRowEvaluationId(row) === undefined);
    const matchedId = unselected
      ? await this.findMatchedEvaluationId({ ...input, plan })
      : undefined;

    return Promise.all(
      rows.map(async (row) => {
        const evaluationId = deriveRowEvaluationId(row) ?? matchedId;
        const cells = datasetCellsOf(row);
        if (evaluationId === undefined) return cells;
        const inputs = await this.deps.evaluations.resolveRunInputs({
          tenantId: input.tenantId,
          evaluationId,
        });

        return withEvaluationVariables({ cells, inputs });
      }),
    );
  }

  /** The latest stored result on the trace the plan matches, for a row that selected no id. */
  private async findMatchedEvaluationId(input: {
    plan: TriggerMatchPlan;
    tenantId: string;
    traceId: string;
  }): Promise<string | undefined> {
    const runs = await this.deps.evaluations.findRunsByTraceId({
      tenantId: input.tenantId,
      traceId: input.traceId,
    });
    const matched = runs
      .filter((run) =>
        matchesTriggerEvaluationRow({ plan: input.plan, row: triggerEvaluationRowOfRun(run) }),
      )
      .toSorted((a, b) => b.createdAt - a.createdAt);

    return matched[0]?.evaluationId;
  }

  private async readPage(input: {
    sql: string;
    tenantId: string;
    traceId: string;
    occurredAtMs: number;
  }): Promise<readonly Record<string, unknown>[]> {
    const { analytics } = this.deps;
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId: input.tenantId }),
      analytics.resolveProjectProtections({ projectId: input.tenantId }),
    ]);
    try {
      await analytics.assertLangWatchQLWithinBounds({ projectId: project.id });
    } catch (error) {
      throw new DispatchError({
        message: `the project's LangWatchQL limit holds back the dataset row for trace ${input.traceId}`,
        retryable: true,
        cause: error,
      });
    }
    const calls = analytics.validateLangWatchQL({
      projectId: project.id,
      protections,
      sql: input.sql,
      isInstantEvalsEnabled: false,
    }).appFunctions;
    const page = await analytics.hydrateLangWatchQLTextPage({
      project,
      protections,
      sql: input.sql,
      calls,
      traceIds: [input.traceId],
      window: { fromMs: input.occurredAtMs - TRIGGER_MICROBATCH_WINDOW_LEAD_MS },
      isInstantEvalsEnabled: false,
    });

    return page.rows;
  }
}
