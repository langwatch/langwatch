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

export type QueryFixes = Readonly<{
  parts: QueryParts;
  level: EditorLevel;
  /** Whether the parts can be changed without losing what the query says beside them. */
  isEditable: boolean;
  onChange: (parts: QueryParts) => void;
  /** What selects these names; undefined where only the member can write it. */
  missing: (names: readonly string[]) => QueryFix | undefined;
  switchToBatch: () => void;
}>;

function addWordsOf(names: readonly string[]): string {
  return names.length > 2 ? "Add them" : `Add ${names.join(" and ")}`;
}

export function queryFixesOf({
  what,
  langy,
  canAskLangy,
}: {
  what: WhatToEvaluate;
  langy: Pick<LangyEdit, "openWith">;
  canAskLangy: boolean;
}): QueryFixes {
  const { parts, level, isEditableInWords: isEditable } = what;
  return {
    parts,
    level,
    isEditable,
    onChange: what.editParts,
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
