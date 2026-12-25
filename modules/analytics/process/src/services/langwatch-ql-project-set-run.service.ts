/**
 * Runs a validated statement over a project set, then reads how complete the answer is. The
 * completeness read follows the main query, never beside it: a refused or failed query costs
 * no second read.
 */
import {
  LWQL_DEFAULT_TIME_ZONE,
  LWQL_TIME_ZONE_PARAMETER,
  type LangWatchQLProjectSetExecuteInput,
  type LangWatchQLQueryResult,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";

import { collapsesSharedRows } from "../rules/langwatch-ql-query-scope.rules.ts";
import { withRunNotes } from "../rules/langwatch-ql-run-result.rules.ts";
import type { ValidatedLangWatchQL } from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLCompletenessService } from "./langwatch-ql-completeness.service.ts";
import type { LangWatchQLExecutionService } from "./langwatch-ql-execution.service.ts";

const completeness = LangWatchQLCompletenessService.create();

type LangWatchQLProjectSetRunInput = Omit<
  Parameters<LangWatchQLExecutionService["execute"]>[0],
  "timeWindow"
> & {
  /** The window the surface asked for; only a statement that follows it is bounded by it. */
  readonly timeWindow?: LangWatchQLTimeWindow;
  readonly sources?: LangWatchQLProjectSetExecuteInput["sources"] | undefined;
};

export class LangWatchQLProjectSetRunService {
  static create(deps: {
    execution: LangWatchQLExecutionService;
    views: readonly LangWatchQLViewDefinition[];
  }): LangWatchQLProjectSetRunService {
    return new LangWatchQLProjectSetRunService(deps);
  }

  private constructor(
    private readonly deps: {
      execution: LangWatchQLExecutionService;
      views: readonly LangWatchQLViewDefinition[];
    },
  ) {}

  /** Executes the statement, then attaches the completeness read when one was reported. */
  async run({
    sources,
    timeWindow,
    ...run
  }: LangWatchQLProjectSetRunInput): Promise<LangWatchQLQueryResult> {
    const { validation, granularity, memberWindows, executor, tenantCapability, database } = run;
    const { views } = this.deps;
    const projectIds = run.projects.map((project) => project.id);
    // Only a statement that follows the window reads within it; one with its own range, such
    // as month to date, would lose Langy traces older than the window from the origin lookup.
    const followedWindow = validation.followsTimeWindow ? timeWindow : void 0;
    const result = await this.deps.execution.execute({
      ...run,
      ...(followedWindow ? { timeWindow: followedWindow } : {}),
    });
    const assessed = await completeness.assess({
      executor,
      tenantCapability,
      projectIds,
      validation,
      database,
      views,
      ...(memberWindows ? { memberWindows } : {}),
      timeWindow: followedWindow,
      granularitySeconds: granularity.followsGranularity ? granularity.granularitySeconds : void 0,
      timeZone: getBucketTimeZone(validation),
      keyedFloor: run.keyedFloor ?? false,
    });
    const limited = withRunNotes({
      result,
      validation,
      granularity,
      followedWindow,
      memberWindows,
      projectIds,
      collapsesSharedRows: collapsesSharedRows({
        tables: validation.tables,
        views,
        database,
        projectIds,
      }),
      sources,
    });
    if (assessed.kind !== "reported") return limited;
    return { ...limited, completeness: assessed.completeness };
  }
}

/** The zone the statement's buckets follow: the one it was bound to, else UTC. */
function getBucketTimeZone(validation: ValidatedLangWatchQL): string {
  const bound = validation.boundParameters?.[LWQL_TIME_ZONE_PARAMETER];
  return typeof bound === "string" ? bound : LWQL_DEFAULT_TIME_ZONE;
}
