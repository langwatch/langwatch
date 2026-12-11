/**
 * A run's result with what it was bound to and the notes on what limited or ignored it.
 * @see specs/lwql/api.feature
 */
import {
  LWQL_DEFAULT_TIME_ZONE,
  LWQL_TIME_ZONE_PARAMETER,
  type LangWatchQLQueryResult,
  type LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";

import { runNotes } from "./langwatch-ql-run-notes.rules.ts";
import { buildRunParams } from "./langwatch-ql-run-params.rules.ts";
import {
  langWatchQLExecutionParameters,
  type ValidatedLangWatchQL,
} from "./langwatch-ql-validation-shape.rules.ts";

export function withRunNotes({
  result,
  validation,
  granularity,
  followedWindow,
  memberWindows,
  sources,
}: {
  result: LangWatchQLQueryResult;
  validation: ValidatedLangWatchQL;
  granularity: Parameters<typeof langWatchQLExecutionParameters>[0]["granularity"];
  followedWindow: LangWatchQLTimeWindow | undefined;
  memberWindows: Parameters<typeof runNotes>[0]["memberWindows"];
  sources: Parameters<typeof runNotes>[0]["sources"];
}): LangWatchQLQueryResult {
  return {
    ...result,
    params: buildRunParams({
      bound: langWatchQLExecutionParameters({ validation, granularity }),
      followedWindow,
    }),
    diagnostics: [
      ...result.diagnostics,
      ...runNotes({
        memberWindows,
        sources,
        followsSources: validation.followsSources,
        granularity,
      }),
    ],
  };
}

/** The zone the statement's buckets follow: the one it was bound to, else UTC. */
export function getBucketTimeZone(validation: ValidatedLangWatchQL): string {
  const bound = validation.boundParameters?.[LWQL_TIME_ZONE_PARAMETER];
  return typeof bound === "string" ? bound : LWQL_DEFAULT_TIME_ZONE;
}
