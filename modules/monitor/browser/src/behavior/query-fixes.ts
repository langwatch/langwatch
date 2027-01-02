/**
 * What How to judge can put right in the query by itself: the variables a judge reads and the
 * query does not select, and the level an engine needs.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type { EditorLevel, QueryParts } from "@langwatch/monitor-contract/draft";

import { withUsualVariables } from "../model/online-evaluation-variable-mapping.ts";
import type { LangyEdit } from "./langy/use-langy-edit.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** A small button's words and what it does. */
export type QueryFix = Readonly<{ label: string; onFix: () => void }>;

/** What keeps the query's parts from being picked, and the tab where they are written instead. */
export type ClosedParts = Readonly<{ why: string; onOpenQuery: () => void }>;

export type QueryFixes = Readonly<{
  parts: QueryParts;
  level: EditorLevel;
  /** Whether the parts can be changed without losing what the query says beside them. */
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
  /** Why the parts cannot be changed here, with the query itself as the way out. */
  closed: ClosedParts | undefined;
  /** What selects these names; undefined where only the member can write it. */
  missing: (names: readonly string[]) => QueryFix | undefined;
  switchToBatch: () => void;
}>;

function addWordsOf(names: readonly string[]): string {
  return names.length > 2 ? "Add them" : `Add ${names.join(" and ")}`;
}

/** None while the query is only being checked, which takes a moment and ends by itself. */
function closedPartsOf({
  what: { isEditableInWords, isBeyondWords, check },
  onOpenQuery,
}: {
  what: Pick<WhatToEvaluate, "isEditableInWords" | "isBeyondWords" | "check">;
  onOpenQuery: () => void;
}): ClosedParts | undefined {
  if (isEditableInWords) return undefined;
  if (isBeyondWords) {
    return {
      why: "The query says more than these fields can show, so change them in the query.",
      onOpenQuery,
    };
  }
  if (check.status === "checking") return undefined;
  const why = check.status === "empty" ? "The query is empty." : "The query has an issue.";
  return { why: `${why} The fields can be picked once it is put right.`, onOpenQuery };
}

export function queryFixesOf({
  what,
  langy,
  canAskLangy,
}: {
  what: WhatToEvaluate;
  langy: Pick<LangyEdit, "openWith" | "setTab">;
  canAskLangy: boolean;
}): QueryFixes {
  const { parts, level, isEditableInWords: isEditable } = what;
  return {
    parts,
    level,
    isEditable,
    onChange: what.editParts,
    closed: closedPartsOf({ what, onOpenQuery: () => langy.setTab("query") }),
    missing: (names) => {
      if (names.length === 0) return undefined;
      const added = isEditable ? withUsualVariables({ parts, names, level }) : undefined;
      if (added) return { label: addWordsOf(names), onFix: () => what.editParts(added) };
      if (!canAskLangy) return undefined;
      return {
        label: "Fix with Langy",
        onFix: () =>
          langy.openWith(
            `Also select ${names.join(" and ")} as ${names.length > 1 ? "variables" : "a variable"}`,
          ),
      };
    },
    switchToBatch: () => what.setLevel("batch"),
  };
}
