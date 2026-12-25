/**
 * One query under Test it and the rows it matched: an online evaluation's own query, or the
 * member's over their traces, which also selects a field once the judge names it.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { useEffect, useRef } from "react";

import type { EditOrigin } from "../model/online-evaluation-edit.ts";
import type { TemplateStart } from "../model/online-evaluation-templates.ts";
import {
  expressionOfMapping,
  fieldExpressionOf,
  fieldLabelOf,
  UPSTREAM_VARIABLE_NAMES,
  variableMappingSourcesOf,
  withVariableReading,
} from "../model/online-evaluation-variable-mapping.ts";
import { type JudgeTestRow, rowsOfTraces } from "../model/judge-test-rows.ts";
import { useMonitorHost } from "../model/monitor-host.ts";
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

function emptyWordsOf({
  hasNoConversationIds,
  level,
}: {
  hasNoConversationIds: boolean;
  level: string;
}): string {
  if (hasNoConversationIds) {
    return "Your traces have no conversation id. Set gen_ai.conversation.id on your spans.";
  }
  const items = level === "conversation" ? "conversation" : "trace";
  return `No ${items} in this range matches the query.`;
}

export function useQueryRows({
  projectId,
  origin,
  start,
  variables,
  isShown,
}: {
  projectId: string;
  /** The online evaluation whose query this is; absent for the member's own. */
  origin: EditOrigin | undefined;
  start: TemplateStart | undefined;
  /** What the judge reads. */
  variables: readonly string[];
  /** Rows are read only while they show; the query itself is kept. */
  isShown: boolean;
}) {
  const monitor = origin?.monitor;
  const what = useWhatToEvaluate({
    projectId,
    initialStatement: monitor?.query ?? start?.statement,
    isSaved: origin !== undefined,
    initialLevel: monitor?.level ?? start?.level ?? startLevelOf(variables),
    initialEndRule: monitor?.endRule,
    initialSchedule: monitor?.schedule,
  });
  useNamedFields({ what, variables, isOwn: origin === undefined });
  const picks = useTestReads({ isBatch: what.isBatch, initialCount: 10 });
  const level = what.savedLevel;
  const canRead = what.isConfirmed && picks.issue === undefined;
  const preview = useOnlineEvaluationPreview({
    projectId,
    statement: what.sentStatement,
    level,
    schedule: what.isBatch ? what.schedule : undefined,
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
  const status = (): RowsStatus => {
    if (preview.data && canRead) return "ready";
    if (what.check.status === "checking") return "loading";
    if (!canRead) return "waiting";
    return preview.isError ? "failed" : "loading";
  };

  const read = (name: string, expression: string) =>
    what.editParts(withVariableReading({ parts: what.parts, name, expression }));
  return {
    what,
    picks,
    rows,
    status: status(),
    retry: () => void preview.refetch(),
    emptyWords: emptyWordsOf({ hasNoConversationIds, level: what.level }),
    mappingSources,
    /** What the query reads as the variable, in a word or two; undefined when it does not. */
    fieldOf: (name: string): string | undefined => {
      const variable = what.parts.variables.find((held) => held.name === name);
      if (variable) return fieldLabelOf({ variable, level: what.level });
      const isUpstream = UPSTREAM_VARIABLE_NAMES.some((upstream) => upstream === name);
      return isUpstream && what.runsAfter.length > 0 ? "the evaluation before" : undefined;
    },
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
