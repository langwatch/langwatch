/**
 * One query under Test it and the rows it matched: an online evaluation's own query, or the
 * member's over their traces, which also selects a field once the judge names it.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { useEffect, useRef } from "react";

import { type JudgeTestRow, rowsOfTraces } from "../model/judge-test-rows.ts";
import type { JudgeTestWork } from "../model/judge-test-work.ts";
import { useMonitorHost } from "../model/monitor-host.ts";
import type { EditOrigin } from "../model/online-evaluation-edit.ts";
import {
  areConditionsUnreadable,
  checkedConditionsOf,
  conditionsApplyOf,
  keptConditionsOf,
} from "../model/online-evaluation-preconditions.ts";
import type { TemplateStart } from "../model/online-evaluation-templates.ts";
import { testCheckedWordsOf } from "../model/online-evaluation-test-range.ts";
import {
  expressionOfMapping,
  fieldExpressionOf,
  fieldLabelOf,
  UPSTREAM_VARIABLE_NAMES,
  variableMappingSourcesOf,
  withVariableReading,
} from "../model/online-evaluation-variable-mapping.ts";
import { useMissingConversationIds } from "./use-missing-conversation-ids.ts";
import { useOnlineEvaluationPreview } from "./use-online-evaluation-preview.ts";
import { useProjectFields } from "./use-project-fields.ts";
import { useTestReads } from "./use-test-reads.ts";
import { useWhatToEvaluate, type WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** Where a list of rows stands: `waiting` while its query cannot be read. */
export type RowsStatus = "waiting" | "loading" | "failed" | "ready";

/** The own query over traces starts at the level its judge reads. */
function startLevelOf(variables: readonly string[]): string | undefined {
  return variables.includes("conversation") ? "conversation" : undefined;
}

/** Selects each field the judge comes to name, once: a variable removed by hand stays removed. */
function useNamedFields({
  what,
  variables,
  isOwn,
}: {
  what: WhatToEvaluate;
  variables: readonly string[];
  isOwn: boolean;
}) {
  const handled = useRef(new Set<string>());
  useEffect(() => {
    if (!isOwn || !what.isEditableInWords) return;
    const fresh = variables.filter((name) => !handled.current.has(name));
    for (const name of fresh) handled.current.add(name);
    const parts = fresh.reduce((held, name) => {
      const expression = fieldExpressionOf({ name, level: what.level });
      const isSelected = held.variables.some((variable) => variable.name === name);
      if (expression === undefined || isSelected) return held;
      return withVariableReading({ parts: held, name, expression });
    }, what.parts);
    if (parts !== what.parts) what.editParts(parts);
  });
}

/** The online evaluation's conditions a match must also meet, once they apply to its runs. */
function conditionsOf({ origin, isBatch }: { origin: EditOrigin | undefined; isBatch: boolean }) {
  if (!origin || conditionsApplyOf({ origin, isBatch }) !== "applied") return undefined;
  const isUnreadable = areConditionsUnreadable(origin);
  return checkedConditionsOf({ kept: keptConditionsOf(origin), isBatch, isUnreadable });
}

function emptyWordsOf({
  hasNoConversationIds,
  level,
  checkedMatches,
  hasConditions,
}: {
  hasNoConversationIds: boolean;
  level: string;
  /** Whether a match must also meet the online evaluation's conditions. */
  hasConditions: boolean;
  checkedMatches: number | undefined;
}): string {
  if (hasNoConversationIds) {
    return "Your traces have no conversation id. Set gen_ai.conversation.id on your spans.";
  }
  const checkedWords = testCheckedWordsOf({ listed: 0, checkedMatches });
  if (checkedWords) return `${checkedWords}.`;
  const items = level === "conversation" ? "conversation" : "trace";
  return hasConditions
    ? `No ${items} in this range matches the query and the online evaluation's conditions.`
    : `No ${items} in this range matches the query.`;
}

/** What the query starts from: the online evaluation's, the member's, the template's or neither. */
function initialQueryOf({
  origin,
  start,
  own,
  variables,
}: {
  origin: EditOrigin | undefined;
  start: TemplateStart | undefined;
  own: JudgeTestWork["query"];
  variables: readonly string[];
}) {
  if (!origin) {
    return {
      initialStatement: own?.statement ?? start?.statement,
      initialLevel: own?.level ?? start?.level ?? startLevelOf(variables),
      isSaved: false,
    };
  }
  const { query, level, endRule, schedule } = origin.monitor;
  return {
    initialStatement: query ?? undefined,
    initialLevel: level ?? undefined,
    initialEndRule: endRule,
    initialSchedule: schedule,
    isSaved: true,
  };
}

function statusOf({
  hasRows,
  canRead,
  isChecking,
  isError,
}: {
  hasRows: boolean;
  canRead: boolean;
  isChecking: boolean;
  isError: boolean;
}): RowsStatus {
  if (hasRows && canRead) return "ready";
  if (isChecking) return "loading";
  if (!canRead) return "waiting";
  return isError ? "failed" : "loading";
}

/** What the query reads as the variable, in a word or two; undefined when it does not. */
function readingOf({ what, name }: { what: WhatToEvaluate; name: string }): string | undefined {
  const variable = what.parts.variables.find((held) => held.name === name);
  if (variable) return fieldLabelOf({ variable, level: what.variablesLevel });
  const isUpstream = UPSTREAM_VARIABLE_NAMES.some((upstream) => upstream === name);
  return isUpstream && what.runsAfter.length > 0 ? "the evaluation before" : undefined;
}

export function useQueryRows({
  projectId,
  origin,
  start,
  own,
  variables,
  isShown,
}: {
  projectId: string;
  /** The online evaluation whose query this is; absent for the member's own. */
  origin: EditOrigin | undefined;
  start: TemplateStart | undefined;
  /** The member's own query as they left it on the page before this one. */
  own?: JudgeTestWork["query"];
  /** What the judge reads. */
  variables: readonly string[];
  /** Rows are read only while they show; the query itself is kept. */
  isShown: boolean;
}) {
  const what = useWhatToEvaluate({
    projectId,
    ...initialQueryOf({ origin, start, own, variables }),
  });
  useNamedFields({ what, variables, isOwn: origin === undefined });
  const picks = useTestReads({ isBatch: what.isBatch, initialCount: 10 });
  const level = what.savedLevel;
  const canRead = what.isConfirmed && picks.issue === undefined;
  const conditions = conditionsOf({ origin, isBatch: what.isBatch });
  const preview = useOnlineEvaluationPreview({
    projectId,
    statement: what.sentStatement,
    level,
    schedule: what.isBatch ? what.schedule : undefined,
    preconditions: conditions,
    ...picks.reads,
    parses: canRead && isShown,
  });
  const hasNoConversationIds = useMissingConversationIds({
    projectId,
    window: picks.reads.window,
    isListEmpty: isShown && level === "conversation" && preview.data?.traces.length === 0,
  });
  const projectFields = useProjectFields({ projectId: isShown ? projectId : undefined });
  const mappingSources = variableMappingSourcesOf({
    level: what.level,
    fields: projectFields,
    offersSpanOutputs: useMonitorHost().isEditorEnabled() === true,
  });
  const rows: readonly JudgeTestRow[] = rowsOfTraces(preview.data?.traces ?? []);
  const read = (name: string, expression: string) =>
    what.editParts(withVariableReading({ parts: what.parts, name, expression }));
  return {
    what,
    picks,
    rows,
    status: statusOf({
      hasRows: preview.data !== undefined,
      canRead,
      isChecking: what.check.status === "checking",
      isError: preview.isError,
    }),
    retry: () => void preview.refetch(),
    emptyWords: emptyWordsOf({
      hasNoConversationIds,
      level: what.level,
      checkedMatches: preview.data?.checkedMatches,
      hasConditions: conditions !== undefined && conditions.length > 0,
    }),
    mappingSources,
    fieldOf: (name: string) => readingOf({ what, name }),
    readAs: read,
    readMapping: (
      name: string,
      mapping: Parameters<typeof expressionOfMapping>[0]["mapping"],
    ): boolean => {
      const expression = expressionOfMapping({ mapping, level: what.level });
      if (expression === undefined) return false;
      read(name, expression);
      return true;
    },
  };
}

export type QueryRows = ReturnType<typeof useQueryRows>;
