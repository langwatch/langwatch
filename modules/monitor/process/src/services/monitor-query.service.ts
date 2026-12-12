/**
 * The query on an online evaluation: whether the project has the query fields
 * (release_online_evaluations_foundations), what a write leaves them as, the match plan derived
 * from them, and the shape a reader sees. ADR-235.
 */
import type { AnalyticsApi, LangWatchQLCondition } from "@langwatch/analytics-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  deriveMonitorMatchPlan,
  MonitorQueryInvalidError,
  monitorQueryLevelOf,
  storedMonitorLevel,
  type Monitor,
  type MonitorDescribeQueryInput,
  type MonitorEndRule,
  type MonitorLevelInput,
  type MonitorMatchPlan,
  type MonitorQueryDescription,
  type MonitorQueryIssue,
  type MonitorQueryWrite,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import {
  endConditionStatement,
  MONITOR_QUERY_FIELDS,
  monitorQuerySettingIssues,
  monitorStatementIssues,
  type MonitorQueryState,
  type MonitorStoredQuerySetting,
} from "../rules/monitor-query.rules.ts";

export const ONLINE_EVALUATIONS_FOUNDATIONS_FLAG = "release_online_evaluations_foundations";

const logger = createLogger("langwatch:monitor:query");

type MonitorQueryServiceOptions = {
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
};

/** What a write stores beside the fields it names. */
export type MonitorQueryColumns = Readonly<{
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorQueryState["schedule"];
  dailyCapUsd?: number | null;
  matchPlan?: MonitorMatchPlan | null;
  threadIdleTimeout?: number | null;
}>;

type MonitorWriteQueryFields = MonitorQueryWrite & {
  level?: MonitorLevelInput | undefined;
  threadIdleTimeout?: number | null | undefined;
};

const WRITE_FIELDS = ["query", "endRule", "schedule", "dailyCapUsd"] as const;

/** The query fields as they stand after a write: each one written, else the stored one. */
function stateAfter(
  write: MonitorWriteQueryFields,
  existing: Pick<Monitor, "level" | MonitorQueryStateField> | undefined,
): MonitorQueryState {
  return {
    level: monitorQueryLevelOf(
      write.level === undefined ? (existing?.level ?? "trace") : storedMonitorLevel(write.level),
    ),
    query: write.query === undefined ? (existing?.query ?? null) : write.query,
    endRule: write.endRule === undefined ? (existing?.endRule ?? null) : write.endRule,
    schedule: write.schedule === undefined ? (existing?.schedule ?? null) : write.schedule,
    dailyCapUsd:
      write.dailyCapUsd === undefined ? (existing?.dailyCapUsd ?? null) : write.dailyCapUsd,
  };
}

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
      return await this.options.featureFlags.isEnabled(ONLINE_EVALUATIONS_FOUNDATIONS_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project has the online evaluation query fields; reading off",
      );
      return false;
    }
  }

  /** A draft's match plan, or the issues that keep it from being saved. */
  async describe(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription> {
    if (!(await this.isEnabled(input.projectId))) {
      return { valid: false, issues: [unavailable("query")] };
    }
    const state: MonitorQueryState = {
      level: monitorQueryLevelOf(storedMonitorLevel(input.level)),
      query: input.query,
      endRule: input.endRule ?? null,
      schedule: input.schedule ?? null,
      dailyCapUsd: null,
    };
    const planned = await this.plan({ projectId: input.projectId, state });
    return "issues" in planned
      ? { valid: false, issues: planned.issues }
      : { valid: true, matchPlan: planned.matchPlan ?? emptyPlanFor(state) };
  }

  /**
   * The query columns a write stores: none for a write that leaves a monitor without a query as
   * it was, else the fields as they stand afterwards and the plan derived from them.
   * @throws MonitorQueryInvalidError when the fields cannot be saved, or the project lacks them.
   */
  async columnsFor(input: {
    projectId: string;
    write: MonitorWriteQueryFields;
    existing?: Pick<Monitor, "level" | MonitorQueryStateField> | undefined;
    /** Stored settings this release reads as unset; a new plan cannot be derived without them. */
    unreadable?: readonly MonitorStoredQuerySetting[];
  }): Promise<MonitorQueryColumns> {
    const { projectId, write, existing } = input;
    const touched = WRITE_FIELDS.filter((field) => write[field] !== undefined);
    if (write.level === "batch" && existing?.level !== "batch") touched.push("query");
    if (touched.length > 0 && !(await this.isEnabled(projectId))) {
      throw new MonitorQueryInvalidError(touched.map((field) => unavailable(field)));
    }
    const state = stateAfter(write, existing);
    const levelChanged =
      existing !== undefined && monitorQueryLevelOf(existing.level) !== state.level;
    const hasQueryFields = WRITE_FIELDS.some((field) => state[field] !== null);
    if (touched.length === 0 && (!hasQueryFields || !levelChanged)) return {};
    const unknown = (input.unreadable ?? []).filter((field) => write[field] === undefined);
    if (unknown.length > 0) throw new MonitorQueryInvalidError(unknown.map(unreadableIssue));

    const planned = await this.plan({ projectId, state });
    if ("issues" in planned) throw new MonitorQueryInvalidError(planned.issues);
    return { ...writtenColumns({ touched, state, write }), matchPlan: planned.matchPlan };
  }

  /**
   * The monitors as a reader of this project sees them: with the query fields and the level named
   * `conversation` where the project has them, without either where it does not.
   */
  async forReaders<T extends Monitor>(input: { projectId: string; monitors: T[] }): Promise<T[]> {
    if (input.monitors.length === 0) return input.monitors;
    if (await this.isEnabled(input.projectId)) {
      return input.monitors.map((monitor) => ({
        ...monitor,
        level: monitorQueryLevelOf(monitor.level),
        query: monitor.query ?? null,
        endRule: monitor.endRule ?? null,
        schedule: monitor.schedule ?? null,
        dailyCapUsd: monitor.dailyCapUsd ?? null,
        matchPlan: monitor.matchPlan ?? null,
      }));
    }
    return input.monitors.map((monitor) => {
      const shown = { ...monitor };
      for (const field of MONITOR_QUERY_FIELDS) delete shown[field];
      return shown;
    });
  }

  /** The match plan the fields describe, or every issue that keeps them from having one. */
  private async plan(input: {
    projectId: string;
    state: MonitorQueryState;
  }): Promise<{ matchPlan: MonitorMatchPlan | null } | { issues: MonitorQueryIssue[] }> {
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
    if (ending) {
      issues.push(
        ...monitorStatementIssues({ field: "endRule", level: "trace", description: ending }),
      );
    }
    if (issues.length > 0) return { issues };
    if (!statement?.valid) return { matchPlan: null };
    return {
      matchPlan: deriveMonitorMatchPlan({
        level: state.level,
        conditions: statement.conditions,
        selections: statement.selections,
        endRule: state.endRule,
        endConditions: ending?.valid ? ending.conditions : ([] as LangWatchQLCondition[]),
      }),
    };
  }

  private describeStatement(input: { projectId: string; sql: string }) {
    return this.options.analytics.describeLangWatchQLStatement(input);
  }
}

type MonitorQueryStateField = (typeof WRITE_FIELDS)[number];

/**
 * Only the fields the write names, so one it leaves out stays as stored; and the idle timeout an
 * end rule's quiet minutes imply when the write does not set one.
 */
function writtenColumns(input: {
  touched: readonly MonitorQueryStateField[];
  state: MonitorQueryState;
  write: MonitorWriteQueryFields;
}): MonitorQueryColumns {
  const { touched, state, write } = input;
  const quietMinutes = state.level === "conversation" ? state.endRule?.quietMinutes : null;
  return {
    ...(touched.includes("query") ? { query: state.query } : {}),
    ...(touched.includes("endRule") ? { endRule: state.endRule } : {}),
    ...(touched.includes("schedule") ? { schedule: state.schedule } : {}),
    ...(touched.includes("dailyCapUsd") ? { dailyCapUsd: state.dailyCapUsd } : {}),
    ...(quietMinutes && write.threadIdleTimeout === undefined
      ? { threadIdleTimeout: quietMinutes * 60 }
      : {}),
  };
}

function unreadableIssue(field: MonitorStoredQuerySetting): MonitorQueryIssue {
  return {
    field,
    code: "query_setting_unreadable",
    message: `This online evaluation's ${field} was saved by a newer release. Send it again to edit the query fields.`,
  };
}

function unavailable(field: MonitorQueryIssue["field"]): MonitorQueryIssue {
  return {
    field,
    code: "query_fields_unavailable",
    message: "Online evaluation queries are not available on this project yet.",
  };
}

/** The plan of a draft with no statement to describe: nothing to match on. */
function emptyPlanFor(state: MonitorQueryState): MonitorMatchPlan {
  return deriveMonitorMatchPlan({
    level: state.level,
    conditions: [],
    selections: [],
    endRule: state.endRule,
    endConditions: [],
  });
}
