import {
  DEFAULT_JUDGE,
  isSameJudge,
  type JudgeBase,
  type JudgeDraft,
  type JudgeWrite,
  judgeWriteOf,
} from "@langwatch/monitor-contract/draft";
/**
 * The evaluator page's form. A save writes the queries changed under Test it, the evaluator, then
 * the labels to move; what it wrote is held, so Save after a failure finishes and repeats nothing.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { type Dispatch, type SetStateAction, useState } from "react";

import { evaluatorIssuesOf, variablesReadBy } from "../model/evaluator-variables.ts";
import {
  examplesChangeOf,
  goneCorrectionsOf,
  sentExamplesOf,
  updatedExamplesOf,
  withSavedExamples,
  withStoredExamples,
} from "../model/judge-examples.ts";
import type { EditOrigin } from "../model/online-evaluation-edit.ts";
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
  withoutFilledModel,
} from "./use-online-evaluation-form.ts";
import { usePiiSimpleCheck } from "./use-pii-check-terms.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** A saved evaluator the page edits. */
export type SavedEvaluator = Readonly<{
  id: string;
  name: string;
  judge: JudgeDraft;
  base: JudgeBase;
}>;

type Revision = EditOrigin["monitor"]["updatedAt"];

/** An online evaluation's query as it stands under Test it. */
export type SharedQuery = Readonly<{
  origin: EditOrigin;
  /** The fields a save writes, as the online evaluation's own editor sends them. */
  fields: ReturnType<typeof levelFieldsOf>;
  /** The same fields as the page opened on them. */
  opened: string;
  /** When the online evaluation was last changed, as the page opened on it; a save holds to it. */
  revision: Revision;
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
  opened?: Pick<SharedQuery, "opened" | "revision"> | undefined;
}): SharedQuery {
  const fields = levelFieldsOf({ what, sample: origin.monitor.sample });
  return {
    origin,
    fields,
    opened: opened?.opened ?? JSON.stringify(fields),
    revision: opened?.revision ?? origin.monitor.updatedAt,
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

type WrittenQuery = Readonly<{ fields: string; query: string; revision: Revision }>;

/** What earlier saves of this visit wrote, part by part. */
type Written = Readonly<{
  name: string | undefined;
  write: JudgeWrite | undefined;
  /** Each online evaluation's fields as last saved, and when, by id. */
  queries: Readonly<Record<string, WrittenQuery>>;
  /** Labels still to move to the version already written. */
  pending: Readonly<{ version: number; labels: readonly string[] }> | undefined;
}>;

/** A new evaluator is an LLM judge until another engine is picked. */
const NEW_JUDGE: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge" };

function useSaveApi() {
  return {
    utils: monitorApi.useUtils(),
    create: monitorApi.evaluators.create.useMutation(),
    check: monitorApi.evaluators.checkUpdate.useMutation(),
    update: monitorApi.evaluators.update.useMutation(),
    assignLabel: monitorApi.evaluators.assignLabel.useMutation(),
    patchMonitor: monitorApi.monitors.patch.useMutation(),
  };
}

/** What every part of a save calls with. */
type SaveCalls = Readonly<{
  api: ReturnType<typeof useSaveApi>;
  projectId: string;
  onFailed: Failed;
}>;

/**
 * Writes one online evaluation's query alone, on the evaluation as this page read or last saved
 * it, so an edit made elsewhere since is never written over; undefined when it failed.
 */
async function saveQuery({
  calls: { api, projectId, onFailed },
  query: { origin, fields, revision },
  written,
}: {
  calls: SaveCalls;
  query: SharedQuery;
  written: WrittenQuery | undefined;
}): Promise<WrittenQuery | undefined> {
  const { id, name } = origin.monitor;
  const isReadSince = !written || revision > written.revision;
  try {
    const { updatedAt } = await api.patchMonitor.mutateAsync({
      projectId,
      id,
      revision: isReadSince ? revision : written.revision,
      changes: fields,
    });
    void api.utils.monitors.getById.invalidate({ projectId, id });
    return { fields: JSON.stringify(fields), query: fields.query, revision: updatedAt };
  } catch (error) {
    onFailed({ error, fallbackTitle: `Couldn't save the query of ${name}` });
    return undefined;
  }
}

/** The judge a save writes, and the one it was last written with. */
type JudgeToCheck = Readonly<{
  /** Absent for an evaluator not saved yet, which no guardrail runs. */
  id: string | undefined;
  write: JudgeWrite;
  from: JudgeWrite | undefined;
  isJudgeChanged: boolean;
}>;

/** Writes the queries changed under Test it; false when one failed or the judge is refused. */
async function saveQueries({
  calls,
  judge,
  queries,
  written,
  onWritten,
}: {
  calls: SaveCalls;
  judge: JudgeToCheck;
  queries: readonly SharedQuery[];
  written: Written["queries"];
  onWritten: (saved: Readonly<{ id: string; query: WrittenQuery }>) => void;
}): Promise<boolean> {
  if (queries.length === 0) return true;
  if (!(await isJudgeAccepted({ calls, judge }))) return false;
  for (const query of queries) {
    const { id } = query.origin.monitor;
    const saved = await saveQuery({ calls, query, written: written[id] });
    if (!saved) return false;
    onWritten({ id, query: saved });
  }
  await refreshOnlineEvaluationList({
    list: calls.api.utils.monitors.getAllForProject,
    projectId: calls.projectId,
  });
  return true;
}

/** The new evaluator's id, or undefined when it was not saved. */
async function createEvaluator({
  calls: { api, projectId, onFailed },
  name,
  write,
  template,
}: {
  calls: SaveCalls;
  name: string;
  write: JudgeWrite;
  template: TemplateStart["ref"];
}): Promise<string | undefined> {
  try {
    const created = await api.create.mutateAsync({
      projectId,
      name,
      type: write.type,
      config: write.config,
      ...(write.failOn && !isDefaultFailOn(write) ? { failOn: write.failOn } : {}),
      ...(write.decisionAsks ? { decisionAsks: write.decisionAsks } : {}),
      ...sentExamplesOf(examplesChangeOf({ from: undefined, to: write })),
      ...(template ? { template } : {}),
    });
    refreshEvaluatorsLeft({ allowance: api.utils.evaluators.getCreationAllowance });
    void api.utils.evaluators.getAll.invalidate({ projectId });
    return created.id;
  } catch (error) {
    onFailed({ error, fallbackTitle: "Couldn't save the evaluator" });
    return undefined;
  }
}

const judgeFieldsOf = (write: JudgeWrite) => ({
  type: write.type,
  config: write.config,
  ...judgeAnswersOf(write),
});

/** Whether the server would take the new judge: asked before the queries it reads are saved. */
async function isJudgeAccepted({
  calls: { api, projectId, onFailed },
  judge: { id, write, from, isJudgeChanged },
}: {
  calls: SaveCalls;
  judge: JudgeToCheck;
}): Promise<boolean> {
  if (!isJudgeChanged || !id) return true;
  try {
    const examples = sentExamplesOf(examplesChangeOf({ from, to: write }));
    await api.check.mutateAsync({ id, projectId, ...judgeFieldsOf(write), ...examples });
    return true;
  } catch (error) {
    onFailed({ error, fallbackTitle: "Couldn't save the evaluator" });
    return false;
  }
}

/** Writes the name, and the judge if it changed; what it stored and its version, or "failed". */
async function updateEvaluator({
  calls: { api, projectId, onFailed },
  id,
  name,
  write,
  from,
  message,
}: {
  calls: SaveCalls;
  id: string;
  name: string;
  /** Absent when only the name changed. */
  write: JudgeWrite | undefined;
  /** The judge as last written. */
  from: JudgeWrite | undefined;
  message: string;
}): Promise<Readonly<{ version: number | null; stored: JudgeWrite | undefined }> | "failed"> {
  const judged = write && {
    ...judgeFieldsOf(write),
    ...(message ? { commitMessage: message } : {}),
    ...sentExamplesOf(examplesChangeOf({ from, to: write })),
  };
  try {
    const updated = await api.update.mutateAsync({ id, projectId, name, ...judged });
    return {
      version: updated.version ?? null,
      stored: write && withStoredExamples({ write, stored: updated }),
    };
  } catch (error) {
    onFailed({ error, fallbackTitle: "Couldn't save the evaluator" });
    return "failed";
  }
}

type LabelMoves = Readonly<{ version: number; labels: readonly string[] }>;

/**
 * What a save moves to the version it wrote: the labels picked in the save dialog, which ticks the
 * ones left to move, or those left to move when there was no dialog.
 */
function labelMovesOf({
  version,
  picked,
  pending,
}: {
  version: number | null;
  picked: readonly string[] | undefined;
  pending: LabelMoves | undefined;
}): LabelMoves | undefined {
  if (version === null) return pending;
  return { version, labels: picked ?? pending?.labels ?? [] };
}

/** Moves each label to the version; what is left to move when one fails. */
async function moveLabels({
  calls: { api, projectId, onFailed },
  evaluatorId,
  moves: { version, labels },
}: {
  calls: SaveCalls;
  evaluatorId: string;
  moves: LabelMoves;
}): Promise<LabelMoves | undefined> {
  for (const [index, label] of labels.entries()) {
    try {
      await api.assignLabel.mutateAsync({ projectId, evaluatorId, label, version });
    } catch (error) {
      const title = `Couldn't move ${label} to v${version}`;
      onFailed({ error, fallbackTitle: title, title: `${title}. Save again to finish.` });
      return { version, labels: labels.slice(index) };
    }
  }
  return undefined;
}

/** What stops a save, by the part of the page that shows it. */
function formIssuesOf({
  judge,
  name,
  changedQueries,
}: {
  judge: ReturnType<typeof evaluatorIssuesOf>;
  name: string;
  changedQueries: readonly SharedQuery[];
}) {
  const isWrong = changedQueries.some((query) => query.isWrong);
  return {
    judge,
    name: name === "" ? "Name this evaluator." : undefined,
    query: isWrong ? "Fix the query under Test it before saving." : undefined,
  };
}

/** The changed queries: those that differ from what was opened or saved last. */
function changedQueriesOf({
  queries,
  written,
}: {
  queries: readonly SharedQuery[];
  written: Written["queries"];
}): SharedQuery[] {
  return queries.filter(
    ({ origin, fields, opened }) =>
      JSON.stringify(fields) !== (written[origin.monitor.id]?.fields ?? opened),
  );
}

function startOf({
  saved,
  start,
}: {
  saved: SavedEvaluator | undefined;
  start: TemplateStart | undefined;
}): { name: string; judge: JudgeDraft } {
  if (saved) return saved;
  return { name: start?.name ?? "", judge: start?.judge ?? NEW_JUDGE };
}

/** Saves the form: the changed queries, the evaluator, then the labels to move. */
function useSaveEvaluator({
  calls,
  saved,
  template,
  setJudge,
  onSaved,
}: {
  calls: SaveCalls;
  saved: SavedEvaluator | undefined;
  template: TemplateStart["ref"];
  setJudge: (next: (held: JudgeDraft) => JudgeDraft) => void;
  onSaved: (saved: SavedEvaluatorResult) => void;
}) {
  const [written, setWritten] = useState<Written>(() => ({
    name: saved?.name,
    write: saved && writeOf({ judge: saved.judge, saved }),
    queries: {},
    pending: undefined,
  }));

  const saveNew = async ({ name, write }: { name: string; write: JudgeWrite }) => {
    const evaluatorId = await createEvaluator({ calls, name, write, template });
    if (evaluatorId === undefined) return false;
    onSaved({ evaluatorId, isNew: true, version: null });
    return true;
  };

  const saveExisting = async ({
    id,
    name,
    judge,
    write,
    isJudgeChanged,
    input,
  }: {
    id: string;
    name: string;
    judge: JudgeDraft;
    write: JudgeWrite;
    isJudgeChanged: boolean;
    input: SaveEvaluatorInput;
  }) => {
    const isSame = !isJudgeChanged && name === written.name;
    const judged = isJudgeChanged ? write : undefined;
    const message = input.message.trim();
    const updated = isSame
      ? undefined
      : await updateEvaluator({
          calls,
          id,
          name,
          write: judged,
          from: written.write,
          message,
        });
    if (updated === "failed") return false;
    const version = updated?.version ?? null;
    const stored = updated?.stored ?? write;
    setJudge((held) => withSavedExamples({ judge: held, saved: judge, write: stored }));
    const moves = labelMovesOf({
      version,
      picked: isJudgeChanged ? input.labels : undefined,
      pending: written.pending,
    });
    setWritten((current) => ({ ...current, name, write: stored, pending: moves }));
    const pending = moves && (await moveLabels({ calls, evaluatorId: id, moves }));
    setWritten((current) => ({ ...current, pending }));
    void calls.api.utils.evaluators.invalidate();
    if (!pending) onSaved({ evaluatorId: id, isNew: false, version: moves?.version ?? null });
    return true;
  };

  const saveChangedQueries = ({
    queries,
    ...judge
  }: Omit<JudgeToCheck, "from"> & { queries: readonly SharedQuery[] }) =>
    saveQueries({
      judge: { ...judge, from: written.write },
      calls,
      queries,
      written: written.queries,
      onWritten: ({ id, query }) =>
        setWritten((current) => ({ ...current, queries: { ...current.queries, [id]: query } })),
    });
  return { written, saveNew, saveExisting, saveChangedQueries };
}

/** What a save writes for the judge. */
function writeOf({
  judge,
  saved,
}: {
  judge: JudgeDraft;
  saved: SavedEvaluator | undefined;
}): JudgeWrite {
  const base = saved?.base;
  const variables = variablesReadBy({ judge, base });
  return judgeWriteOf({ judge, variables, base, evaluatorId: saved?.id });
}

/** Takes the examples whose correction is gone out of the draft, so the next save finishes. */
function dropGoneCorrections({
  error,
  projectId,
  api,
  setJudge,
}: {
  error: unknown;
  projectId: string;
  api: SaveCalls["api"];
  setJudge: Dispatch<SetStateAction<JudgeDraft>>;
}): void {
  const gone = goneCorrectionsOf(error);
  if (gone.length === 0) return;
  setJudge((held) => ({
    ...held,
    examples: held.examples.filter(({ annotationId }) => !gone.includes(annotationId)),
  }));
  void api.utils.evaluationReviews.getCorrections.invalidate({ projectId });
}

/** Whether a saved evaluator detected PII before its price; one that can't be read counts so. */
function useIsOlderPiiEvaluator({
  projectId,
  saved,
}: {
  projectId: string;
  saved: SavedEvaluator | undefined;
}): boolean {
  const read = monitorApi.evaluators.detectedPiiBeforePrice.useQuery(
    { projectId, id: saved?.id ?? "" },
    { enabled: saved?.judge.engine === "pii" },
  );
  return read.data ?? read.isError;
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
  const [name, setName] = useState(() => startOf({ saved, start }).name);
  const [heldJudge, setJudge] = useState(() => startOf({ saved, start }).judge);
  const [hasAttempted, setHasAttempted] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const api = useSaveApi();
  const calls: SaveCalls = {
    api,
    projectId,
    onFailed: (failure) => {
      dropGoneCorrections({ error: failure.error, projectId, api, setJudge });
      onFailed(failure);
    },
  };
  const saver = useSaveEvaluator({ calls, saved, template: start?.ref, setJudge, onSaved });
  const { written } = saver;

  const { judge, defaultModel, filledModel } = useJudgeWithModel({
    projectId,
    judge: heldJudge,
    setJudge,
  });
  const { piiUnavailable, runsSimplePiiCheck } = usePiiSimpleCheck({
    projectId,
    enabled: judge.engine === "pii",
    isOlder: useIsOlderPiiEvaluator({ projectId, saved }),
  });
  const trimmed = name.trim();
  const variables = variablesReadBy({ judge, base: saved?.base });
  const write = writeOf({ judge, saved });
  const isJudgeChanged = !written.write || !isSameJudge(write, written.write);
  const changedQueries = changedQueriesOf({ queries, written: written.queries });
  const issues = formIssuesOf({
    judge: evaluatorIssuesOf({
      judge,
      variables,
      piiUnavailableReason: piiUnavailable?.reason,
    }),
    name: trimmed,
    changedQueries,
  });
  const isChecking = changedQueries.some(({ isConfirmed, isWrong }) => !isConfirmed && !isWrong);
  const canSave = issues.judge.length === 0 && !issues.name && !issues.query && !isChecking;

  /** Whether the evaluator was written; a label left to move does not undo that. */
  const save = async (input: SaveEvaluatorInput = { message: "", labels: [] }) => {
    setHasAttempted(true);
    if (!canSave || isSaving) return false;
    setIsSaving(true);
    try {
      const judged = { id: saved?.id, write, isJudgeChanged };
      if (!(await saver.saveChangedQueries({ ...judged, queries: changedQueries }))) return false;
      const evaluator = { name: trimmed, write };
      return saved
        ? await saver.saveExisting({ ...evaluator, id: saved.id, judge, isJudgeChanged, input })
        : await saver.saveNew(evaluator);
    } finally {
      setIsSaving(false);
    }
  };

  const persistedAs = {
    evaluation: JSON.stringify([written.name ?? "", []]),
    ...(written.write && saved ? { judge: JSON.stringify(written.write) } : {}),
  };
  const writtenAs = {
    evaluation: JSON.stringify([trimmed, changedQueries.map(({ fields }) => fields)]),
    // A model the form filled in by itself is no change of the member's.
    judge: JSON.stringify(writeOf({ judge: withoutFilledModel({ judge, filledModel }), saved })),
  };
  return {
    name,
    setName,
    judge,
    setJudge,
    defaultModel,
    /** Whether PII detection runs the simple check here, without the PII model. */
    runsSimplePiiCheck,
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
    /** Whether a new evaluator is being written; its page then opens without later edits. */
    isCreating: isSaving && saved === undefined,
    isJudgeChanged,
    /** What a save changes of the judge's examples. */
    examplesChange: examplesChangeOf({ from: written.write, to: write }),
    /** How many of them the save writes again under a newer correction. */
    examplesUpdated: updatedExamplesOf({ from: written.write, to: write }),
    changedQueries,
    /** The queries this page saved, and when, by online evaluation. */
    savedQueries: written.queries,
    /** Labels an earlier save still has to move. */
    pendingLabels: written.pending?.labels ?? [],
    /** Whether Save would write anything. */
    hasChanges:
      isJudgeChanged ||
      writtenAs.evaluation !== persistedAs.evaluation ||
      written.pending !== undefined,
    /** What Save would write, as text, for the leave prompt. */
    writtenAs,
    persistedAs,
  };
}

export type EvaluatorForm = ReturnType<typeof useEvaluatorForm>;
