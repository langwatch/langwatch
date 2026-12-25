/**
 * The evaluator page's form. A save writes the queries changed under Test it, the evaluator, then
 * the labels to move; what it wrote is held, so Save after a failure finishes and repeats nothing.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { useState } from "react";

import { evaluatorIssuesOf, variablesReadBy } from "../model/evaluator-variables.ts";
import type { EditOrigin } from "../model/online-evaluation-edit.ts";
import {
  DEFAULT_JUDGE,
  isSameJudge,
  judgeWriteOf,
  type JudgeBase,
  type JudgeDraft,
  type JudgeWrite,
} from "../model/online-evaluation-judge.ts";
import { keptConditionsOf, sentConditionsOf } from "../model/online-evaluation-preconditions.ts";
import type { TemplateStart } from "../model/online-evaluation-templates.ts";
import { monitorApi } from "./monitor-api.ts";
import { refreshOnlineEvaluationList } from "./refresh-online-evaluation-list.ts";
import { useJudgeWithModel } from "./use-default-judge-model.ts";
import { refreshEvaluatorsLeft } from "./use-evaluators-left.ts";
import {
  isDefaultFailOn,
  isQueryWrong,
  judgeAnswersOf,
  levelFieldsOf,
  sentEndRuleOf,
  settingsOf,
  withoutFilledModel,
} from "./use-online-evaluation-form.ts";
import { usePiiModelUnavailability } from "./use-pii-redaction.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** A saved evaluator the page edits. */
export type SavedEvaluator = Readonly<{
  id: string;
  name: string;
  judge: JudgeDraft;
  base: JudgeBase;
}>;

/** An online evaluation's query as it stands under Test it. */
export type SharedQuery = Readonly<{
  origin: EditOrigin;
  /** The fields a save writes, as the online evaluation's own editor sends them. */
  fields: ReturnType<typeof levelFieldsOf> & { endRule: ReturnType<typeof sentEndRuleOf> };
  /** The same fields as the page opened on them. */
  opened: string;
  isConfirmed: boolean;
  /** Whether its check answered that it cannot be saved, rather than not answering yet. */
  isWrong: boolean;
  variables: readonly string[];
}>;

export function sharedQueryOf({
  origin,
  what,
  opened,
}: {
  origin: EditOrigin;
  what: WhatToEvaluate;
  opened?: string | undefined;
}): SharedQuery {
  const fields = {
    ...levelFieldsOf({ what, sample: origin.monitor.sample }),
    endRule: sentEndRuleOf(what),
  };
  return {
    origin,
    fields,
    opened: opened ?? JSON.stringify(fields),
    isConfirmed: what.isConfirmed,
    isWrong: isQueryWrong(what),
    variables: what.parts.variables.map(({ name }) => name),
  };
}

export type SaveEvaluatorInput = Readonly<{
  /** Kept on the version this save writes. */
  message: string;
  /** The labels moved to the new version. */
  labels: readonly string[];
}>;

type SavedEvaluatorResult = Readonly<{
  evaluatorId: string;
  isNew: boolean;
  /** The version this save wrote, if it wrote one. */
  version: number | null;
}>;

type Failed = (failure: { error: unknown; fallbackTitle: string; title?: string }) => void;

/** What earlier saves of this visit wrote, part by part. */
type Written = Readonly<{
  name: string | undefined;
  write: JudgeWrite | undefined;
  /** Each online evaluation's fields as last saved, by id. */
  queries: Readonly<Record<string, string>>;
  /** Labels still to move to the version already written. */
  pending: Readonly<{ version: number; labels: readonly string[] }> | undefined;
}>;

/** A new evaluator is an LLM judge until another engine is picked. */
const NEW_JUDGE: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge" };

function useSaveApi() {
  return {
    utils: monitorApi.useUtils(),
    create: monitorApi.evaluators.create.useMutation(),
    update: monitorApi.evaluators.update.useMutation(),
    assignLabel: monitorApi.evaluators.assignLabel.useMutation(),
    updateMonitor: monitorApi.monitors.update.useMutation(),
  };
}

export function useEvaluatorForm({
  projectId,
  saved,
  start,
  queries,
  onSaved,
  onFailed,
}: {
  projectId: string;
  /** Absent for a new evaluator. */
  saved: SavedEvaluator | undefined;
  /** The template a new evaluator starts from. */
  start: TemplateStart | undefined;
  /** The online evaluations' queries opened under Test it. */
  queries: readonly SharedQuery[];
  onSaved: (saved: SavedEvaluatorResult) => void;
  onFailed: Failed;
}) {
  const [name, setName] = useState(saved?.name ?? start?.name ?? "");
  const [heldJudge, setJudge] = useState(saved?.judge ?? start?.judge ?? NEW_JUDGE);
  const base = saved?.base;
  const writeFor = (judge: JudgeDraft) =>
    judgeWriteOf({
      judge,
      variables: variablesReadBy({ judge, base }),
      base,
      evaluatorId: saved?.id,
    });
  const [written, setWritten] = useState<Written>(() => ({
    name: saved?.name,
    write: saved && writeFor(saved.judge),
    queries: {},
    pending: undefined,
  }));
  const [hasAttempted, setHasAttempted] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const api = useSaveApi();

  const { judge, defaultModel, filledModel } = useJudgeWithModel({
    projectId,
    judge: heldJudge,
    setJudge,
    enabled: true,
  });
  const piiUnavailable = usePiiModelUnavailability({ projectId, enabled: judge.engine === "pii" });
  const variables = variablesReadBy({ judge, base });
  const write = writeFor(judge);
  const judgeIssues = evaluatorIssuesOf({
    judge,
    variables,
    piiUnavailableReason: piiUnavailable?.reason,
  });
  const isJudgeChanged = !written.write || !isSameJudge(write, written.write);
  const changedQueries = queries.filter(
    ({ origin, fields, opened }) =>
      JSON.stringify(fields) !== (written.queries[origin.monitor.id] ?? opened),
  );
  const issues = {
    judge: judgeIssues,
    name: name.trim() === "" ? "Name this evaluator." : undefined,
    query: changedQueries.some(({ isWrong }) => isWrong)
      ? "Fix the query under Test it before saving."
      : undefined,
  };
  const isChecking = changedQueries.some(({ isConfirmed, isWrong }) => !isConfirmed && !isWrong);
  const canSave = judgeIssues.length === 0 && !issues.name && !issues.query && !isChecking;

  /** Writes the queries changed under Test it; false when one failed. */
  const saveQueries = async (): Promise<boolean> => {
    for (const { origin, fields } of changedQueries) {
      const { monitor } = origin;
      try {
        await api.updateMonitor.mutateAsync({
          projectId,
          id: monitor.id,
          name: monitor.name,
          checkType: monitor.checkType,
          settings: settingsOf({ monitor, isJudgeChanged: false }),
          executionMode: "ON_MESSAGE",
          ...fields,
          dailyCapUsd: monitor.dailyCapUsd ?? null,
          evaluatorLabel: monitor.evaluatorLabel ?? null,
          preconditions: sentConditionsOf(keptConditionsOf(origin)),
          mappings: monitor.mappings ?? null,
          evaluatorId: origin.evaluatorId,
        });
      } catch (error) {
        onFailed({ error, fallbackTitle: `Couldn't save the query of ${monitor.name}` });
        return false;
      }
      setWritten((current) => ({
        ...current,
        queries: { ...current.queries, [monitor.id]: JSON.stringify(fields) },
      }));
      void api.utils.monitors.getById.invalidate({ projectId, id: monitor.id });
    }
    if (changedQueries.length > 0) {
      await refreshOnlineEvaluationList({ list: api.utils.monitors.getAllForProject, projectId });
    }
    return true;
  };

  const createEvaluator = async (): Promise<boolean> => {
    try {
      const created = await api.create.mutateAsync({
        projectId,
        name: name.trim(),
        type: write.type,
        config: write.config,
        ...(write.failOn && !isDefaultFailOn(write) ? { failOn: write.failOn } : {}),
        ...(write.decisionAsks ? { decisionAsks: write.decisionAsks } : {}),
        ...(start?.ref ? { template: start.ref } : {}),
      });
      refreshEvaluatorsLeft({ allowance: api.utils.evaluators.getCreationAllowance });
      void api.utils.evaluators.getAll.invalidate({ projectId });
      onSaved({ evaluatorId: created.id, isNew: true, version: null });
      return true;
    } catch (error) {
      onFailed({ error, fallbackTitle: "Couldn't save the evaluator" });
      return false;
    }
  };

  /** Writes the name and the judge if either changed; the version it wrote, or "failed". */
  const updateEvaluator = async (
    { id }: SavedEvaluator,
    message: string,
  ): Promise<number | null | "failed"> => {
    if (!isJudgeChanged && name.trim() === written.name) return null;
    try {
      const updated = await api.update.mutateAsync({
        id,
        projectId,
        name: name.trim(),
        ...(isJudgeChanged
          ? {
              type: write.type,
              config: write.config,
              ...(message ? { commitMessage: message } : {}),
              ...judgeAnswersOf(write),
            }
          : {}),
      });
      return updated.version ?? null;
    } catch (error) {
      onFailed({ error, fallbackTitle: "Couldn't save the evaluator" });
      return "failed";
    }
  };

  /** Moves each label to the version; the ones left when one fails. */
  const moveLabels = async ({
    id,
    version,
    labels,
  }: {
    id: string;
    version: number;
    labels: readonly string[];
  }): Promise<readonly string[]> => {
    for (const [index, label] of labels.entries()) {
      try {
        await api.assignLabel.mutateAsync({ projectId, evaluatorId: id, label, version });
      } catch (error) {
        const title = `Couldn't move ${label} to v${version}`;
        onFailed({ error, fallbackTitle: title, title: `${title}. Save again to finish.` });
        return labels.slice(index);
      }
    }
    return [];
  };

  const saveExisting = async (
    evaluator: SavedEvaluator,
    input: SaveEvaluatorInput,
  ): Promise<boolean> => {
    const version = await updateEvaluator(evaluator, input.message.trim());
    if (version === "failed") return false;
    const toMove =
      version === null ? written.pending : { version, labels: input.labels };
    setWritten((current) => ({ ...current, name: name.trim(), write, pending: toMove }));
    const left = toMove ? await moveLabels({ id: evaluator.id, ...toMove }) : [];
    const pending = toMove && left.length > 0 ? { ...toMove, labels: left } : undefined;
    setWritten((current) => ({ ...current, pending }));
    void api.utils.evaluators.invalidate();
    if (!pending) {
      onSaved({
        evaluatorId: evaluator.id,
        isNew: false,
        version: version ?? toMove?.version ?? null,
      });
    }
    return true;
  };

  /** Whether the evaluator was written; a label left to move does not undo that. */
  const save = async (input: SaveEvaluatorInput = { message: "", labels: [] }) => {
    setHasAttempted(true);
    if (!canSave || isSaving) return false;
    setIsSaving(true);
    try {
      if (!(await saveQueries())) return false;
      return saved ? await saveExisting(saved, input) : await createEvaluator();
    } finally {
      setIsSaving(false);
    }
  };

  // A model the form filled in by itself is no change of the member's.
  const memberJudge = withoutFilledModel({ judge, filledModel });
  return {
    name,
    setName,
    judge,
    setJudge,
    defaultModel,
    variables,
    write,
    /** What stops a save; shown once Save was pressed. */
    issues,
    canSave,
    /** Whether a changed query is still being checked, so Save waits. */
    isChecking,
    hasAttempted,
    save,
    isSaving,
    isJudgeChanged,
    changedQueries,
    /** Labels an earlier save still has to move. */
    hasPendingLabels: written.pending !== undefined,
    /** Whether Save would write anything. */
    hasChanges:
      isJudgeChanged ||
      name.trim() !== (written.name ?? "") ||
      changedQueries.length > 0 ||
      written.pending !== undefined,
    /** What Save would write, as text, for the leave prompt. */
    writtenAs: {
      evaluation: JSON.stringify([name.trim(), changedQueries.map(({ fields }) => fields)]),
      judge: JSON.stringify(writeFor(memberJudge)),
    },
    persistedAs: {
      evaluation: JSON.stringify([written.name ?? "", []]),
      ...(written.write && saved ? { judge: JSON.stringify(written.write) } : {}),
    },
  };
}

export type EvaluatorForm = ReturnType<typeof useEvaluatorForm>;
