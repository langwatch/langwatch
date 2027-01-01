/**
 * The query on an online evaluation: whether the project has the query fields
 * (release_online_evaluations_editor), what a write leaves them as, the match plan derived
 * from them, and the shape a reader sees. ADR-235.
 */
import type {
  AnalyticsApi,
  LangWatchQLCondition,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import {
  EvaluatorNotFoundError,
  evaluatorOwnSettingsOf,
  evaluatorRunsQueryEngine,
  judgeTextOf,
  mayBeRetiredQuestion,
  QUERY_EVALUATOR_TYPE,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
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
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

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
  MONITOR_QUERY_FIELDS,
  monitorExecutionModeIssues,
  monitorQuerySettingIssues,
  monitorStatementIssues,
  microbatchStatementIssues,
  queryFieldUnavailableIssue,
  unreadableQuerySettingIssue,
  type MonitorQueryState,
} from "../rules/monitor-query.rules.ts";

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor";

const logger = createLogger("langwatch:monitor:query");

type MonitorQueryServiceOptions = {
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  evaluators: Pick<
    EvaluatorApi,
    "findById" | "findByIdWithFields" | "atLabelOrLatest" | "findRetiredTypes"
  >;
};

export class MonitorQueryService {
  static create(options: MonitorQueryServiceOptions): MonitorQueryService {
    return new MonitorQueryService(options);
  }

  private constructor(private readonly options: MonitorQueryServiceOptions) {}

  /** Whether the project has the query fields; an unreadable flag reads as off. */
  async isEnabled(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.options.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.options.featureFlags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error },
        "Could not read whether the project has the online evaluation query fields; reading off",
      );
      return false;
    }
  }

  /** A draft's match plan, or the issues that keep it from being saved. */
  async describe(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription> {
    if (!(await this.isEnabled(input.projectId))) {
      return { valid: false, issues: [queryFieldUnavailableIssue("query")] };
    }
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

  /** What a new online evaluation starts with, and whether the project can save a query. */
  async defaults(input: {
    projectId: string;
    level: MonitorLevelInput;
    evaluatorId?: string | undefined;
  }): Promise<MonitorQueryDefaults> {
    const { projectId, evaluatorId } = input;
    const defaults = {
      ...monitorQueryDefaultsOf(input.level),
      isAvailable: await this.isEnabled(projectId),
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
   * @throws MonitorQueryInvalidError when the fields cannot be saved, or the project lacks them.
   */
  async columnsFor(input: {
    projectId: string;
    write: MonitorWriteQueryFields;
    existing?: MonitorQueryExisting | undefined;
    /** Stored settings this release reads as unset; a new plan cannot be derived without them. */
    unreadable?: readonly MonitorStoredQuerySetting[];
    /** Whether the evaluator version for the judge the write names is saved right after it. */
    isJudgeSavedNext?: boolean;
    /** Whether the query is LangWatch's own text, which no reader's access is asked for. */
    isSystemStatement?: boolean;
  }): Promise<MonitorQueryColumns> {
    const { projectId, existing, isJudgeSavedNext = false, isSystemStatement = false } = input;
    const { write, touched, gated } = writeAfterMove({ write: input.write, existing });
    if (gated.length > 0 && !(await this.isEnabled(projectId))) {
      throw new MonitorQueryInvalidError(gated.map((field) => queryFieldUnavailableIssue(field)));
    }
    const state = stateAfter({ write, existing });
    // Only a query can lack TraceId; whatever the write changed, a deterministic one is rechecked.
    const isDeterministic =
      state.query !== null &&
      (await this.runsQueryEngine({ projectId, write, existing, isJudgeSavedNext }));
    const recheck = isDeterministic && (await this.isEnabled(projectId));
    const executionMode = write.executionMode ?? existing?.executionMode;
    const refused = monitorExecutionModeIssues({ level: state.level, executionMode });
    if (refused.length > 0) throw new MonitorQueryInvalidError(refused);
    if (
      touched.length === 0 &&
      !recheck &&
      !(await this.replansOnLevelChange({ projectId, state, existing }))
    ) {
      return clearedMark({ write, existing });
    }
    const unknown = (input.unreadable ?? []).filter((field) => write[field] === undefined);
    if (unknown.length > 0)
      throw new MonitorQueryInvalidError(unknown.map(unreadableQuerySettingIssue));

    const planned = await this.plan({ projectId, state, isDeterministic, isSystemStatement });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    return {
      ...writtenColumns({ touched, state, write }),
      matchPlan: planned.matchPlan,
      ...clearedMark({ write, existing }),
    };
  }

  /**
   * The match plan a copy into this project stores, its statements judged as a save there judges
   * them; no field for a monitor holding none. The flag only hides a copy's query, so it is
   * judged with the flag off too.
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
   * The query columns the upgrade's move writes as the system, whatever the editor flag says,
   * with the plan derived as a member's save of that statement and end rule derives it. Refuses a
   * plan other than every trace, or every end of the rule, at conversation level (ADR-274).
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
    const planned = await this.plan({
      projectId: input.projectId,
      state,
      isSystemStatement: true,
    });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    if (!planned.matchPlan || !isMovedPlan({ plan: planned.matchPlan, endRule })) {
      throw new Error("The moved query did not derive the plan the move writes");
    }
    return { statement: input.query, matchPlan: planned.matchPlan, endRule };
  }

  /**
   * The monitors as a reader of this project sees them: with the query fields where the project
   * has them, without them where it does not, and never the query-only precondition. The level
   * stays as stored (ADR-235 decision 5).
   */
  async forReaders<T extends Monitor>(input: { projectId: string; monitors: T[] }): Promise<T[]> {
    if (input.monitors.length === 0) return input.monitors;
    const monitors = input.monitors.map((monitor) => ({
      ...monitor,
      preconditions: withoutQueryOnlyPrecondition(monitor.preconditions),
    }));
    if (await this.isEnabled(input.projectId)) {
      return monitors.map((monitor) => ({
        ...monitor,
        query: monitor.query ?? null,
        endRule: monitor.endRule ?? null,
        schedule: monitor.schedule ?? null,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        cappedUntil: monitor.cappedUntil ?? null,
        matchPlan: monitor.matchPlan ?? null,
      }));
    }
    return monitors.map((monitor) => {
      const shown = { ...monitor };
      for (const field of MONITOR_QUERY_FIELDS) delete shown[field];
      return shown;
    });
  }

  /**
   * One monitor as a reader sees it, saying whether its judge asks the question the upgrade wrote:
   * without saved mappings such a judge reads the plain input, not the whole trace (ADR-286).
   */
  async forReader({
    projectId,
    monitor,
  }: {
    projectId: string;
    monitor: MonitorWithEvaluator;
  }): Promise<MonitorWithEvaluator> {
    const [shown = monitor] = await this.forReaders({ projectId, monitors: [monitor] });
    const { evaluator } = monitor;
    const own = evaluatorOwnSettingsOf(evaluator?.config);
    const question = judgeTextOf(own.kind === "none" ? undefined : own.settings);
    if (!evaluator || !mayBeRetiredQuestion(question)) return shown;
    const { id: evaluatorId, version } = evaluator;
    const lineage = { projectId, evaluatorId, version, question };
    const written = await this.options.evaluators.findRetiredTypes(lineage);
    return written.length > 0 ? { ...shown, asksMovedQuestion: true } : shown;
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
   * monitor holding query fields. Without the flag the stored fields are left as they are.
   */
  private async replansOnLevelChange(input: {
    projectId: string;
    state: MonitorQueryState;
    existing: MonitorQueryExisting | undefined;
  }): Promise<boolean> {
    const { projectId, state, existing } = input;
    const levelChanged =
      existing !== undefined && monitorQueryLevelOf(existing.level) !== state.level;
    const hasQueryFields = MONITOR_QUERY_WRITE_FIELDS.some((field) => state[field] !== null);
    return levelChanged && hasQueryFields && (await this.isEnabled(projectId));
  }

  /** The match plan the fields describe, or every issue that keeps them from having one. */
  private async plan(input: {
    projectId: string;
    state: MonitorQueryState;
    /** A deterministic check runs on the micro-batch whatever the plan's mode (ADR-247). */
    isDeterministic?: boolean;
    /** Only the query is LangWatch's own; an end condition is always judged as its writer's. */
    isSystemStatement?: boolean;
  }): Promise<
    | { matchPlan: MonitorMatchPlan | null; selections: readonly LangWatchQLSelection[] }
    | { issues: MonitorQueryIssue[] }
  > {
    const { projectId, state, isSystemStatement = false } = input;
    const issues = monitorQuerySettingIssues(state);
    const [statement, ending] = await Promise.all([
      state.query === null
        ? undefined
        : this.describeStatement({ projectId, sql: state.query, isSystemStatement }),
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

  private describeStatement({
    isSystemStatement = false,
    ...input
  }: {
    projectId: string;
    sql: string;
    isSystemStatement?: boolean;
  }) {
    return this.options.analytics.describeLangWatchQLStatement({
      ...input,
      ...(isSystemStatement ? { isSystemStatement } : {}),
    });
  }
}
