import {
  classifyLangWatchQLRunRefusal,
  type AnalyticsApi,
  type LangWatchQLProtections,
  type LangWatchQLTextPage,
} from "@langwatch/analytics-contract";
import {
  matchesTriggerEvaluationRow,
  TRIGGER_EVALUATION_ORIGIN_GUARD,
  type TriggerMatchPlan,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import type { EvaluationApi, EvaluationRunData } from "@langwatch/evaluation-contract";
import { DispatchError } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";
import { REDACTED_MARKER, type TraceApi } from "@langwatch/trace-contract";

import { TRIGGER_MICROBATCH_WINDOW_LEAD_MS } from "../../../rules/automation-microbatch.rules.ts";
import {
  assignRowEvaluationIds,
  datasetCellsOf,
  deriveRowEvaluationId,
  selectedRowsOfTrace,
  type TriggerDatasetCell,
  withEvaluationVariables,
} from "../../../rules/trigger-dataset-row.rules.ts";
import { triggerEvaluationRowOfRun } from "../../../rules/trigger-evaluation-row.rules.ts";
import { withoutReason } from "../../../rules/trigger-follow-up.rules.ts";
import { withAddedConditions } from "../../../rules/trigger-statement.rules.ts";
import type { AutomationQueryRefusals } from "../../query-refusal/services/automation-query-refusal-late.service.ts";

type QueryRowsAnalytics = Pick<
  AnalyticsApi,
  | "resolveApiKeyRunCaller"
  | "resolveSavedBackgroundQueryProtections"
  | "assertLangWatchQLWithinBounds"
  | "validateLangWatchQL"
  | "hydrateLangWatchQLTextPage"
>;
type QueryRowsEvaluations = Pick<EvaluationApi, "resolveRunInputs" | "findRunsByTraceId">;
type QueryRowsTraces = Pick<TraceApi, "hideRestrictedContent">;

/**
 * The dataset rows a rows statement gives one matched trace: the statement read as the project for
 * that trace alone, an evaluation's variables from its inputs. Spec: trigger-dataset-rows.feature.
 */
export class TriggerQueryRowsService {
  private constructor(
    private readonly deps: Readonly<{
      analytics: QueryRowsAnalytics;
      evaluations: QueryRowsEvaluations;
      traces: QueryRowsTraces;
      refusals: AutomationQueryRefusals;
    }>,
  ) {}

  static create(deps: {
    analytics: QueryRowsAnalytics;
    evaluations: QueryRowsEvaluations;
    traces: QueryRowsTraces;
    /** Pauses a trigger whose query the privacy settings refuse. */
    refusals: AutomationQueryRefusals;
  }): TriggerQueryRowsService {
    return new TriggerQueryRowsService(deps);
  }

  async findSelectedRows(input: {
    trigger: Pick<TriggerSummary, "id" | "query" | "matchPlan" | "monitorId">;
    tenantId: string;
    traceId: string;
    occurredAtMs: number;
    /** Leaves the evaluation's variables empty where a privacy rule restricts trace content. */
    hidesRestrictedVariables?: boolean;
  }): Promise<Record<string, TriggerDatasetCell>[]> {
    const plan = input.trigger.matchPlan;
    const query = input.trigger.query ?? "";
    // Backfill and audit results never become rows, as on the micro-batch page pass.
    const sql =
      plan?.subject === "evaluations"
        ? withAddedConditions({ sql: query, plan, extra: [TRIGGER_EVALUATION_ORIGIN_GUARD] })
        : query;
    const rows = selectedRowsOfTrace({ rows: await this.readPage({ ...input, sql }), ...input });
    if (plan?.subject !== "evaluations") return rows.map(datasetCellsOf);
    const unselected = rows.some((row) => deriveRowEvaluationId(row) === undefined);
    const candidates = unselected ? await this.findMatchedRuns({ ...input, plan }) : [];
    const evaluationIds = assignRowEvaluationIds({ rows, candidates });

    return Promise.all(
      rows.map(async (row, index) => {
        const evaluationId = evaluationIds[index];
        const cells = datasetCellsOf(row);
        if (evaluationId === undefined) return cells;
        const inputs = await this.deps.evaluations.resolveRunInputs({
          tenantId: input.tenantId,
          evaluationId,
        });

        return withEvaluationVariables({
          cells,
          inputs: input.hidesRestrictedVariables
            ? await this.hideRestrictedVariables({ projectId: input.tenantId, inputs })
            : inputs,
        });
      }),
    );
  }

  /** A variable does not say which part of the trace it holds, so any restriction empties it. */
  private async hideRestrictedVariables(input: {
    projectId: string;
    inputs: Readonly<Record<string, unknown>>;
  }): Promise<Record<string, unknown>> {
    const contents = Object.entries(input.inputs).map(([name, value]) => ({
      name,
      value,
      derivedText: name,
    }));
    const readable = await this.deps.traces.hideRestrictedContent({
      projectId: input.projectId,
      contents,
      marker: REDACTED_MARKER,
    });
    return Object.fromEntries(
      readable.map(({ name, value, derivedText }) => [
        name,
        derivedText === REDACTED_MARKER ? "" : value,
      ]),
    );
  }

  /** The stored results on the trace the plan matches, latest first, for rows with no id. */
  private async findMatchedRuns(input: {
    plan: TriggerMatchPlan;
    tenantId: string;
    traceId: string;
  }): Promise<EvaluationRunData[]> {
    const runs = await this.deps.evaluations.findRunsByTraceId({
      tenantId: input.tenantId,
      traceId: input.traceId,
    });
    return runs
      .filter((run) =>
        matchesTriggerEvaluationRow({ plan: input.plan, row: triggerEvaluationRowOfRun(run) }),
      )
      .toSorted((a, b) => b.createdAt - a.createdAt);
  }

  private async readPage(input: {
    trigger: Pick<TriggerSummary, "id" | "query" | "monitorId">;
    sql: string;
    tenantId: string;
    traceId: string;
    occurredAtMs: number;
  }): Promise<readonly Record<string, unknown>[]> {
    const { analytics } = this.deps;
    const readAt = nowInstant().epochMilliseconds;
    const [project, protections] = await Promise.all([
      analytics.resolveApiKeyRunCaller({ projectId: input.tenantId }),
      analytics.resolveSavedBackgroundQueryProtections({ projectId: input.tenantId }),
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
    const trigger = { id: input.trigger.id, query: input.trigger.query ?? "" };
    // A follow-up's row goes on without its reason where output is hidden; an unread policy waits.
    const hidesReason =
      Boolean(input.trigger.monitorId) &&
      protections.canSeeCapturedOutput !== true &&
      !protections.isContentPolicyUnreadable;
    const sql = hidesReason ? withoutReason(input.sql) : input.sql;
    let page: LangWatchQLTextPage;
    try {
      const calls = analytics.validateLangWatchQL({
        projectId: project.id,
        protections,
        sql,
        isInstantEvalsEnabled: false,
      }).appFunctions;
      page = await analytics.hydrateLangWatchQLTextPage({
        project,
        protections,
        sql,
        calls,
        traceIds: [input.traceId],
        window: { fromMs: input.occurredAtMs - TRIGGER_MICROBATCH_WINDOW_LEAD_MS },
        isInstantEvalsEnabled: false,
      });
    } catch (error) {
      throw await this.refusedRead({ ...input, trigger, protections, readAt, error });
    }
    await this.deps.refusals.clear({ projectId: input.tenantId, trigger });
    // A truncated page would land as success with rows missing; the same read truncates again.
    if (!page.isComplete) {
      throw new DispatchError({
        message: `the dataset rows of trace ${input.traceId} pass the read's byte ceiling`,
        retryable: false,
        customerMessage:
          "The rows this query selects for one trace are too large to add to the dataset. " +
          "Select fewer or smaller columns.",
      });
    }

    return page.rows;
  }

  /**
   * What a failed read throws. One the privacy settings refuse is tried again until the trigger is
   * paused; one they could not be read for waits, at no attempt; the rest is thrown as it came.
   */
  private async refusedRead(input: {
    trigger: { id: string; query: string };
    tenantId: string;
    traceId: string;
    protections: LangWatchQLProtections;
    /** When the refused read began. */
    readAt: number;
    error: unknown;
  }): Promise<unknown> {
    const { error, protections } = input;
    const refusal = classifyLangWatchQLRunRefusal({ error, protections });
    if (refusal.kind === "other") return error;
    if (refusal.kind === "withheld") {
      const outcome = await this.deps.refusals.record({
        projectId: input.tenantId,
        trigger: input.trigger,
        gates: refusal.gates,
        readAt: input.readAt,
      });
      if (outcome === "stopped") return error;
    }
    return new DispatchError({
      message: `the project's privacy settings hold back the dataset row for trace ${input.traceId}`,
      retryable: true,
      cause: error,
      awaitsCheck: refusal.kind === "unverified",
    });
  }
}
