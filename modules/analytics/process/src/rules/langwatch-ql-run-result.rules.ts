/**
 * A run's result with what it was bound to and the notes on what limited or ignored it.
 * @see specs/lwql/api.feature
 */
import type { LangWatchQLQueryResult, LangWatchQLTimeWindow } from "@langwatch/analytics-contract";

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
  projectIds,
  collapsesSharedRows,
  sources,
}: {
  result: LangWatchQLQueryResult;
  validation: ValidatedLangWatchQL;
  granularity: Parameters<typeof langWatchQLExecutionParameters>[0]["granularity"];
  followedWindow: LangWatchQLTimeWindow | undefined;
  memberWindows: Parameters<typeof runNotes>[0]["memberWindows"];
  projectIds: Parameters<typeof runNotes>[0]["projectIds"];
  collapsesSharedRows: Parameters<typeof runNotes>[0]["collapsesSharedRows"];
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
        projectIds,
        collapsesSharedRows,
        sources,
        followsSources: validation.followsSources,
        granularity,
      }),
    ],
  };
}
