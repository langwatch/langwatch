/**
 * What would fill an empty Test it list: a longer range, traces from outside the live application,
 * or both. Reads one trace at a time, and nothing until the list came back empty.
 */
import type { OnlineEvaluationTestPreview } from "@langwatch/evaluation-contract";
import type { QueryParts } from "@langwatch/monitor-contract/draft";
import { isApplicationCondition, printStatement } from "@langwatch/monitor-contract/draft";

import { emptyTestWordsOf, type EmptyTestWidening } from "../model/online-evaluation-empty-test.ts";
import {
  isLongestRange,
  LAST_NINETY_DAYS,
  LONGEST_WINDOW,
} from "../model/online-evaluation-test-range.ts";
import { useOnlineEvaluationPreview } from "./use-online-evaluation-preview.ts";
import type { useTestReads } from "./use-test-reads.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** The parts without the condition that keeps only the live application's traffic. */
function withoutApplicationFilter(parts: QueryParts): QueryParts {
  return {
    ...parts,
    conditions: parts.conditions.filter((condition) => !isApplicationCondition(condition)),
  };
}

type Listing = Omit<Parameters<typeof useOnlineEvaluationPreview>[0], "limit">;

function useWidening({
  listing,
  what,
  isListEmpty,
  canReadOlder,
}: {
  /** What the empty list was read with. */
  listing: Listing;
  what: Pick<WhatToEvaluate, "parts" | "isEditableInWords" | "level" | "isBatch">;
  isListEmpty: boolean;
  /** Whether the range is shorter than the longest one, and the project keeps older traces. */
  canReadOlder: boolean;
}): EmptyTestWidening | undefined {
  const { parts, level, isBatch } = what;
  const isFiltered = what.isEditableInWords && parts.conditions.some(isApplicationCondition);
  const unfiltered = printStatement(withoutApplicationFilter(parts), level, { isBatch });
  const asksOlder = isListEmpty && canReadOlder;
  const older = useOnlineEvaluationPreview({
    ...listing,
    window: LONGEST_WINDOW,
    limit: 1,
    parses: asksOlder,
  });
  const isOlderEmpty = !asksOlder || older.data?.traces.length === 0;
  const asksOthers = isListEmpty && isFiltered && isOlderEmpty;
  const others = useOnlineEvaluationPreview({
    ...listing,
    statement: unfiltered,
    limit: 1,
    parses: asksOthers,
  });
  const asksBoth = asksOthers && canReadOlder && others.data?.traces.length === 0;
  const both = useOnlineEvaluationPreview({
    ...listing,
    statement: unfiltered,
    window: LONGEST_WINDOW,
    limit: 1,
    parses: asksBoth,
  });
  if (asksOlder && holdsTraces(older)) return "range";
  if (asksOthers && holdsTraces(others)) return "traffic";
  if (asksBoth && holdsTraces(both)) return "both";
  return undefined;
}

/** The reason an empty list is empty and the click that fills it; undefined when nothing would. */
export function useWidenedTest({
  listing,
  what,
  noun,
  preview,
  isSkipped,
  picks,
}: {
  listing: Listing;
  what: WhatToEvaluate;
  /** "traces" or "conversations". */
  noun: string;
  preview: OnlineEvaluationTestPreview | undefined;
  /** Whether the empty list is explained already. */
  isSkipped: boolean;
  picks: Pick<ReturnType<typeof useTestReads>, "range" | "setRange">;
}): Readonly<{ words: string; action: string; onWiden: () => void }> | undefined {
  const isEmpty = preview?.traces.length === 0 && preview.checkedMatches === undefined;
  const widening = useWidening({
    listing,
    what,
    isListEmpty: listing.parses && !isSkipped && isEmpty,
    // A preset that was cut already reads all the project keeps; two picked dates may not.
    canReadOlder:
      picks.range.kind === "custom" ||
      (!isLongestRange(picks.range) && typeof preview?.cutToDays !== "number"),
  });
  if (!widening) return undefined;
  return {
    ...emptyTestWordsOf({ widening, noun, isCustomRange: picks.range.kind === "custom" }),
    onWiden: () => {
      if (widening !== "range") what.editParts(withoutApplicationFilter(what.parts));
      if (widening !== "traffic") picks.setRange(LAST_NINETY_DAYS);
    },
  };
}

function holdsTraces({ data }: { data?: { traces: readonly unknown[] } | undefined }): boolean {
  return (data?.traces.length ?? 0) > 0;
}
