/**
 * The query on an online evaluation: what a write leaves its fields as, the match plan
 * derived from them, and the shape a reader sees. ADR-235.
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import {
  EvaluatorNotFoundError,
  evaluatorRunsQueryEngine,
  QUERY_EVALUATOR_TYPE,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import {
  deriveMonitorMatchPlan,
  missingMonitorVariablesOf,
  MonitorQueryInvalidError,
  monitorQueryDefaultsOf,
  monitorQueryLevelOf,
  storedMonitorLevel,
  withoutQueryOnlyPrecondition,
  type Monitor,
  type MonitorDescribeQueryInput,
  type MonitorEndRule,
  type MonitorLevelInput,
  type MonitorMatchPlan,
  type MonitorQueryDefaults,
  type MonitorQueryDescription,
  type MonitorQueryIssue,
  type MonitorStoredQuerySetting,
} from "@langwatch/monitor-contract";

import { monitorEvaluatorReadsOf } from "../rules/monitor-evaluator-reads.rules.ts";
import { isMovedPlan } from "../rules/monitor-move.rules.ts";
import {
  clearedMark,
  MONITOR_QUERY_WRITE_FIELDS,
  stateAfter,
  writeAfterMove,
  writtenColumns,
  type MonitorQueryColumns,
  type MonitorQueryExisting,
  type MonitorWriteQueryFields,
} from "../rules/monitor-query-write.rules.ts";
import {
  batchStatementIssues,
  conversationStatementIssues,
  emptyPlanFor,
  endConditionIssues,
  endConditionStatement,
  monitorExecutionModeIssues,
  monitorQuerySettingIssues,
  monitorStatementIssues,
  microbatchStatementIssues,
  unreadableQuerySettingIssue,
  type MonitorQueryState,
} from "../rules/monitor-query.rules.ts";

type MonitorQueryServiceOptions = {
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  evaluators: Pick<EvaluatorApi, "findById" | "findByIdWithFields" | "atLabelOrLatest">;
};

export class MonitorQueryService {
  static create(options: MonitorQueryServiceOptions): MonitorQueryService {
    return new MonitorQueryService(options);
  }

  private constructor(private readonly options: MonitorQueryServiceOptions) {}

  /** A draft's match plan, or the issues that keep it from being saved. */
  async describe(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription> {
    const state: MonitorQueryState = {
      level: monitorQueryLevelOf(storedMonitorLevel(input.level)),
      query: input.query,
      endRule: input.endRule ?? null,
      schedule: input.schedule ?? null,
      dailyCapUsd: null,
    };
    const planned = await this.plan({ projectId: input.projectId, state });
    if ("issues" in planned) return { valid: false, issues: planned.issues };
    const matchPlan = planned.matchPlan ?? emptyPlanFor(state);
    const deterministicIssues = microbatchStatementIssues({
      mode: matchPlan.mode,
      selections: planned.selections,
      isDeterministic: true,
    });
    return { valid: true, matchPlan, deterministicIssues };
  }

  /** What a new online evaluation starts with. */
  async defaults(input: {
    projectId: string;
    level: MonitorLevelInput;
    evaluatorId?: string | undefined;
  }): Promise<MonitorQueryDefaults> {
    const { projectId, evaluatorId } = input;
    const defaults = {
      ...monitorQueryDefaultsOf(input.level),
      isAvailable: true,
    };
    if (!evaluatorId) return { ...defaults, evaluator: null };
    const evaluator = await this.options.evaluators.findByIdWithFields({
      id: evaluatorId,
      projectId,
    });
    if (!evaluator) throw new EvaluatorNotFoundError(evaluatorId);
    const reads = monitorEvaluatorReadsOf(evaluator);
    const missingVariables = missingMonitorVariablesOf({ reads, selected: defaults.variables });
    return { ...defaults, evaluator: { ...reads, missingVariables } };
  }

  /**
   * The query columns a write stores: none for a write that leaves a monitor without a query as
   * it was, else the fields as they stand afterwards and the plan derived from them.
   * @throws MonitorQueryInvalidError when the fields cannot be saved.
   */
  async columnsFor(input: {
    projectId: string;
    write: MonitorWriteQueryFields;
    existing?: MonitorQueryExisting | undefined;
    /** Stored settings this release reads as unset; a new plan cannot be derived without them. */
    unreadable?: readonly MonitorStoredQuerySetting[];
    /** Whether the evaluator version for the judge the write names is saved right after it. */
    isJudgeSavedNext?: boolean;
  }): Promise<MonitorQueryColumns> {
    const { projectId, existing, isJudgeSavedNext = false } = input;
    const { write, touched } = writeAfterMove({ write: input.write, existing });
    const state = stateAfter({ write, existing });
    // Only a query can lack TraceId; whatever the write changed, a deterministic one is rechecked.
    const isDeterministic =
      state.query !== null &&
      (await this.runsQueryEngine({ projectId, write, existing, isJudgeSavedNext }));
    const executionMode = write.executionMode ?? existing?.executionMode;
    const refused = monitorExecutionModeIssues({ level: state.level, executionMode });
    if (refused.length > 0) throw new MonitorQueryInvalidError(refused);
    if (
      touched.length === 0 &&
      !isDeterministic &&
      !this.replansOnLevelChange({ state, existing })
    ) {
      return clearedMark({ write, existing });
    }
    const unknown = (input.unreadable ?? []).filter((field) => write[field] === undefined);
    if (unknown.length > 0)
      throw new MonitorQueryInvalidError(unknown.map(unreadableQuerySettingIssue));

    const planned = await this.plan({ projectId, state, isDeterministic });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    return {
      ...writtenColumns({ touched, state, write }),
      matchPlan: planned.matchPlan,
      ...clearedMark({ write, existing }),
    };
  }

  /**
   * The match plan a copy into this project stores, its statements judged as a save there judges
   * them; no field for a monitor holding none.
   * @throws MonitorQueryInvalidError when a save of the same query would be refused here.
   */
  async matchPlanForCopy(input: {
    projectId: string;
    source: MonitorQueryExisting;
    /** The evaluator the copy runs, already in this project, at its latest version. */
    evaluatorId: string | null;
  }): Promise<Pick<MonitorQueryColumns, "matchPlan">> {
    const { projectId, source } = input;
    const write = { evaluatorId: input.evaluatorId, evaluatorLabel: null };
    const state = stateAfter({ write, existing: source });
    if (state.query === null && !state.endRule?.alsoEndsWhen) return {};
    // A copy saves no evaluator version after it.
    const isDeterministic =
      state.query !== null &&
      (await this.runsQueryEngine({
        projectId,
        write,
        existing: source,
        isJudgeSavedNext: false,
      }));
    const planned = await this.plan({ projectId, state, isDeterministic });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    return { matchPlan: planned.matchPlan };
  }

  /**
   * The query columns the upgrade's move writes as the system, with the plan derived as a member's
   * save of that statement and end rule derives it. Refuses a plan other than every trace, or every
   * end of the rule, at conversation level (ADR-274).
   */
  async movedQueryColumns(input: {
    projectId: string;
    query: string;
    endRule: MonitorEndRule | null;
  }): Promise<{ statement: string; matchPlan: MonitorMatchPlan; endRule: MonitorEndRule | null }> {
    const { endRule } = input;
    const state: MonitorQueryState = {
      level: endRule ? "conversation" : "trace",
      query: input.query,
      endRule,
      schedule: null,
      dailyCapUsd: null,
    };
    const planned = await this.plan({ projectId: input.projectId, state });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    if (!planned.matchPlan || !isMovedPlan({ plan: planned.matchPlan, endRule })) {
      throw new Error("The moved query did not derive the plan the move writes");
    }
    return { statement: input.query, matchPlan: planned.matchPlan, endRule };
  }

  /**
   * The monitor as a reader sees it: every query field, null where unset, and never the query-only
   * precondition. The level stays as stored (ADR-235 decision 5).
   */
  forReader<T extends Monitor>(monitor: T): T {
    return {
      ...monitor,
      preconditions: withoutQueryOnlyPrecondition(monitor.preconditions),
      query: monitor.query ?? null,
      endRule: monitor.endRule ?? null,
      schedule: monitor.schedule ?? null,
      dailyCapUsd: monitor.dailyCapUsd ?? null,
      cappedUntil: monitor.cappedUntil ?? null,
      matchPlan: monitor.matchPlan ?? null,
    };
  }

  /**
   * Whether the monitor runs the query engine after the write, decided as the run decides it: from
   * the evaluator version it runs (ADR-247). A `langwatch/query` check type counts too. A full save
   * naming a judge for the same evaluator and label is checked for that one, saved after it.
   */
  private async runsQueryEngine(input: {
    projectId: string;
    write: MonitorWriteQueryFields;
    existing: MonitorQueryExisting | undefined;
    isJudgeSavedNext: boolean;
  }): Promise<boolean> {
    const { projectId, write, existing, isJudgeSavedNext } = input;
    if ((write.checkType ?? existing?.checkType) === QUERY_EVALUATOR_TYPE) return true;
    const id = write.evaluatorId !== undefined ? write.evaluatorId : existing?.evaluatorId;
    if (!id) return false;
    const savedLabel = existing?.evaluatorLabel ?? null;
    const label = write.evaluatorLabel === undefined ? savedLabel : write.evaluatorLabel;
    const keepsEvaluator = write.evaluatorId === existing?.evaluatorId && label === savedLabel;
    if (isJudgeSavedNext && keepsEvaluator) return false;
    const evaluator = await this.options.evaluators.findById({ id, projectId });
    if (!evaluator) return false;
    const version = await this.options.evaluators.atLabelOrLatest({ evaluator, label });
    return evaluatorRunsQueryEngine(version);
  }

  /**
   * Whether a write that names no query field still needs a new plan: the level changed on a
   * monitor holding query fields.
   */
  private replansOnLevelChange(input: {
    state: MonitorQueryState;
    existing: MonitorQueryExisting | undefined;
  }): boolean {
    const { state, existing } = input;
    const levelChanged =
      existing !== undefined && monitorQueryLevelOf(existing.level) !== state.level;
    const hasQueryFields = MONITOR_QUERY_WRITE_FIELDS.some((field) => state[field] !== null);
    return levelChanged && hasQueryFields;
  }

  /** The match plan the fields describe, or every issue that keeps them from having one. */
  private async plan(input: {
    projectId: string;
    state: MonitorQueryState;
    /** A deterministic check runs on the micro-batch whatever the plan's mode (ADR-247). */
    isDeterministic?: boolean;
  }): Promise<
    | { matchPlan: MonitorMatchPlan | null; selections: readonly LangWatchQLSelection[] }
    | { issues: MonitorQueryIssue[] }
  > {
    const { projectId, state } = input;
    const issues = monitorQuerySettingIssues(state);
    const [statement, ending] = await Promise.all([
      state.query === null ? undefined : this.describeStatement({ projectId, sql: state.query }),
      state.endRule?.alsoEndsWhen
        ? this.describeStatement({
            projectId,
            sql: endConditionStatement(state.endRule.alsoEndsWhen),
          })
        : undefined,
    ]);
    if (statement) {
      issues.push(
        ...monitorStatementIssues({ field: "query", level: state.level, description: statement }),
      );
    }
    if (ending && state.endRule?.alsoEndsWhen) {
      issues.push(
        ...monitorStatementIssues({ field: "endRule", level: "trace", description: ending }),
        ...endConditionIssues({ condition: state.endRule.alsoEndsWhen, description: ending }),
      );
    }
    if (issues.length > 0) return { issues };
    if (!statement?.valid) return { matchPlan: null, selections: [] };
    const matchPlan = deriveMonitorMatchPlan({
      level: state.level,
      conditions: statement.conditions,
      selections: statement.selections,
      endRule: state.endRule,
      endConditions: ending?.valid ? ending.conditions : ([] as LangWatchQLCondition[]),
    });
    const refused = [
      ...microbatchStatementIssues({
        mode: matchPlan.mode,
        selections: statement.selections,
        isDeterministic: input.isDeterministic,
      }),
      ...conversationStatementIssues({ level: state.level, selections: statement.selections }),
      ...batchStatementIssues({ level: state.level, description: statement }),
    ];
    return refused.length > 0
      ? { issues: refused }
      : { matchPlan, selections: statement.selections };
  }

  private describeStatement(input: { projectId: string; sql: string }) {
    return this.options.analytics.describeLangWatchQLStatement(input);
  }
}
