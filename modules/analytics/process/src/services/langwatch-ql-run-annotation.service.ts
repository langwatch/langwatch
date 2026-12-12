/**
 * What a run's result carries beyond its rows: the completeness read, then the bound parameters
 * and the notes on what limited or ignored it.
 * @see specs/lwql/api.feature
 */
import {
  LWQL_DEFAULT_TIME_ZONE,
  LWQL_TIME_ZONE_PARAMETER,
  type LangWatchQLMemberWindow,
  type LangWatchQLQueryResult,
  type LangWatchQLTimeWindow,
  type RunSources,
} from "@langwatch/analytics-contract";

import { collapsesSharedRows } from "../rules/langwatch-ql-query-scope.rules.ts";
import { withRunNotes } from "../rules/langwatch-ql-run-result.rules.ts";
import type { ValidatedLangWatchQL } from "../rules/langwatch-ql-validation-shape.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";
import {
  LangWatchQLCompletenessService,
  type LangWatchQLCompletenessInput,
} from "./langwatch-ql-completeness.service.ts";
import type { LangWatchQLGranularityResolution } from "./langwatch-ql-time-window.service.ts";

const lwqlCompleteness = LangWatchQLCompletenessService.create();

/** What the run tells its notes beyond the result, the projects and the collapse it works out. */
type RunNoteInputs = {
  readonly validation: ValidatedLangWatchQL;
  readonly granularity: LangWatchQLGranularityResolution;
  readonly followedWindow: LangWatchQLTimeWindow | undefined;
  readonly memberWindows: readonly LangWatchQLMemberWindow[] | undefined;
  readonly sources: RunSources | undefined;
};

export class LangWatchQLRunAnnotationService {
  static create(): LangWatchQLRunAnnotationService {
    return new LangWatchQLRunAnnotationService();
  }

  private constructor() {}

  /** Read after the main query, never beside it: a refused or failed query costs no second read. */
  async annotate({
    result,
    executor,
    tenantCapability,
    projectIds,
    database,
    views,
    notes,
  }: {
    readonly result: LangWatchQLQueryResult;
    readonly executor: LangWatchQLCompletenessInput["executor"];
    readonly tenantCapability: string;
    readonly projectIds: readonly string[];
    readonly database: string;
    readonly views: readonly LangWatchQLViewDefinition[];
    readonly notes: RunNoteInputs;
  }): Promise<LangWatchQLQueryResult> {
    const { validation, granularity, followedWindow, memberWindows } = notes;
    const completeness = await lwqlCompleteness.assess({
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
    });
    const limited = withRunNotes({
      result,
      ...notes,
      projectIds,
      collapsesSharedRows: collapsesSharedRows({
        tables: validation.tables,
        views,
        database,
        projectIds,
      }),
    });
    if (completeness.kind !== "reported") return limited;
    return { ...limited, completeness: completeness.completeness };
  }
}

/** The zone the statement's buckets follow: the one it was bound to, else UTC. */
function getBucketTimeZone(validation: ValidatedLangWatchQL): string {
  const bound = validation.boundParameters?.[LWQL_TIME_ZONE_PARAMETER];
  return typeof bound === "string" ? bound : LWQL_DEFAULT_TIME_ZONE;
}
