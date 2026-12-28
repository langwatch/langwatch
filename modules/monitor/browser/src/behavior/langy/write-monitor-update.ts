/**
 * Langy's update of the open draft: the server reads its query, then every field lands in one
 * step, unless the member changed one of them meanwhile.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { type MonitorQueryDescription, monitorRunsAfterOf } from "@langwatch/monitor-contract";
import {
  changedSinceOf,
  type DraftIssue,
  editAsLangy,
  type EditorDraft,
  levelIssuesOf,
  type MonitorUpdate,
  type MonitorUpdateField,
  partsFromPlan,
  readRevisionText,
  type SavedEvaluator,
  sentFieldsOf,
  sentWhatOf,
  setLabel,
  variablesLevelOf,
  writeMonitorUpdate,
  writeWhatUpdate,
} from "@langwatch/monitor-contract/draft";

import {
  offeredEvaluatorsOf,
  savedEvaluatorOf,
} from "../../model/online-evaluation-evaluator-picker.ts";
import { labelAfterJudge } from "../../model/online-evaluation-evaluator-target.ts";
import { type GivenToJudge, givenToJudgeOf } from "../../model/online-evaluation-given.ts";
import type { DraftStep } from "./langy-marks.ts";
import { type OpenEditor, type ReadEditor, stateOf, writeWindowOf } from "./open-editor.ts";
import { wordsBeforeOf } from "./use-langy-edit.ts";

type Refused = Readonly<{ kind: "refused"; issues: readonly DraftIssue[] }>;
type Changed = Readonly<{ kind: "draft_changed"; changed: readonly MonitorUpdateField[] }>;
type Written = Readonly<{ kind: "written"; revision: number }>;

/** What came of an update; `revision` is the one the page has to draw. */
export type UpdateOutcome = Refused | Changed | Written;

type Read<Value> = Readonly<{ kind: "read"; value: Value }> | Refused;

const WHAT_FIELDS: readonly MonitorUpdateField[] = ["level", "query", "schedule", "endRule"];

function refusedFor(issue: DraftIssue): Refused {
  return { kind: "refused", issues: [issue] };
}

const UNCHECKED = { field: "query", message: "The query could not be checked. Try again." };
const TOO_LATE = {
  field: "revision",
  message: "Checking it took too long, so nothing was written. Try again.",
};

const SAVING = {
  field: "save",
  message:
    "The member pressed Save, so nothing was written. Wait until it is saved or they closed the dialog.",
};

/** What the server says of the query, its level and its timing as the update leaves them. */
async function describeUpdated({
  editor,
  draft,
}: {
  editor: OpenEditor;
  /** The draft with What to evaluate as sent. */
  draft: EditorDraft;
}): Promise<MonitorQueryDescription | undefined> {
  const { level, query, schedule, endRule } = sentWhatOf(draft.what);
  const { utils, projectId } = editor;
  const sent = {
    projectId,
    level,
    query,
    ...(schedule ? { schedule } : {}),
    ...(endRule ? { endRule } : {}),
  };
  try {
    return await utils.monitors.describeQuery.fetch(sent);
  } catch {
    return undefined;
  }
}

/** What the server read, with the query it read it from. */
type ReadQuery = Readonly<{ query: string; level: string; given: GivenToJudge }>;

/** What the judge is given once the update is in, or why its query cannot be. */
async function givenAfter({
  editor,
  update,
}: {
  editor: OpenEditor;
  update: MonitorUpdate;
}): Promise<Read<ReadQuery | undefined>> {
  const whatSent = sentFieldsOf(update).filter((field) => WHAT_FIELDS.includes(field));
  if (whatSent.length === 0) return { kind: "read", value: undefined };
  const { held, what, origin } = editor;
  const draft = writeWhatUpdate({ draft: held.draft, update, shown: what });
  const { level, query } = sentWhatOf(draft.what);
  const issues = levelIssuesOf({ update, level });
  if (issues.length > 0) return { kind: "refused", issues };
  if (query === "") return { kind: "read", value: undefined };
  const answer = await describeUpdated({ editor, draft });
  if (!answer) return refusedFor(UNCHECKED);
  if (!answer.valid) {
    const refusals = answer.issues.map(({ field, message }) => ({ field, message }));
    return { kind: "refused", issues: refusals };
  }
  const reading = {
    parts: partsFromPlan(answer.matchPlan),
    runsAfter: monitorRunsAfterOf(answer.matchPlan),
    level: draft.what.level,
    variablesLevel: variablesLevelOf(draft.what),
    isRead: true,
    isBatch: draft.what.isBatch,
  };
  const { judge } = draft.form.judge;
  const given = givenToJudgeOf({ reading, origin, judge });
  return { kind: "read", value: { query, level, given } };
}

/** The evaluator the update names, or why an online evaluation cannot run it. */
async function pickedBy({
  editor,
  update,
}: {
  editor: OpenEditor;
  update: MonitorUpdate;
}): Promise<Read<SavedEvaluator | undefined>> {
  const { evaluatorId: id } = update;
  if (id === undefined) return { kind: "read", value: undefined };
  const { utils, projectId } = editor;
  const row = await utils.evaluators.getById.fetch({ projectId, id }).catch(() => null);
  if (!row) {
    const message = "This project has no evaluator with that id.";
    return refusedFor({ field: "evaluatorId", message });
  }
  if (offeredEvaluatorsOf({ rows: [row], search: "" }).length === 0) {
    const message = "An online evaluation cannot run that evaluator.";
    return refusedFor({ field: "evaluatorId", message });
  }
  return { kind: "read", value: savedEvaluatorOf(row) };
}

/** Another evaluator starts on its latest version, unless the update names a label. */
function withItsLabel({
  editor,
  update,
  before,
  after,
}: {
  editor: OpenEditor;
  update: MonitorUpdate;
  before: EditorDraft;
  after: EditorDraft;
}): EditorDraft {
  if (update.evaluatorLabel !== undefined) return after;
  const label = labelAfterJudge({
    label: before.form.label,
    judge: before.form.judge.judge,
    next: after.form.judge.judge,
    origin: editor.origin,
  });
  return setLabel({ draft: after, label });
}

/** Whether the member changed the query while the server read it for another field. */
function isOutOfDate({
  read,
  draft,
  update,
  shown,
}: {
  read: ReadQuery | undefined;
  draft: EditorDraft;
  update: MonitorUpdate;
  shown: OpenEditor["what"];
}): boolean {
  if (!read) return false;
  const { query, level } = sentWhatOf(writeWhatUpdate({ draft, update, shown }).what);
  return query !== read.query || level !== read.level;
}

/** Every field in one step on the draft as it is at that moment, or none. */
function writeAtOnce({
  editor,
  update,
  revision,
  read,
  picked,
}: {
  editor: OpenEditor;
  update: MonitorUpdate;
  revision: number;
  read: ReadQuery | undefined;
  picked: SavedEvaluator | undefined;
}): UpdateOutcome {
  const { held, what, form } = editor;
  const { judge } = stateOf(editor).draft;
  // A page that closed meanwhile holds no draft to write.
  let outcome: UpdateOutcome = { kind: "draft_changed", changed: sentFieldsOf(update) };
  const steps: DraftStep[] = [];
  held.edit((draft) => {
    const changed = changedSinceOf({ draft, revision, update });
    if (changed.length > 0) {
      outcome = { kind: "draft_changed", changed };
      return draft;
    }
    if (isOutOfDate({ read, draft, update, shown: what })) {
      outcome = { kind: "draft_changed", changed: ["query"] };
      return draft;
    }
    const written = writeMonitorUpdate({
      draft,
      update,
      shown: what,
      given: read?.given.given ?? form.given,
      selection: read?.given.selection ?? form.selection,
      picked,
      read: judge,
    });
    if (written.kind === "refused") {
      outcome = written;
      return draft;
    }
    const to = () => withItsLabel({ editor, update, before: draft, after: written.draft });
    const next = editAsLangy({ draft, words: wordsBeforeOf(what), to });
    outcome = { kind: "written", revision: next.revision };
    steps.push({ before: draft, after: next });
    return next;
  });
  steps.forEach(form.followExamples);
  return outcome;
}

export async function writeLangyUpdate({
  read,
  update,
  arrivedAt,
}: {
  read: ReadEditor;
  update: MonitorUpdate;
  /** When the update reached the page; now, when the caller does not say. */
  arrivedAt?: number | undefined;
}): Promise<UpdateOutcome> {
  const isTooLate = writeWindowOf({ arrivedAt });
  const editor = read();
  const { opening, draft } = editor.held;
  const readFrom = readRevisionText({ text: update.revision, opening, latest: draft.revision });
  if (readFrom.kind === "other_opening") {
    return { kind: "draft_changed", changed: sentFieldsOf(update) };
  }
  const { revision } = readFrom;
  const changed = changedSinceOf({ draft, revision, update });
  if (changed.length > 0) return { kind: "draft_changed", changed };
  if (editor.isSaving) return refusedFor(SAVING);
  const [given, picked] = await Promise.all([
    givenAfter({ editor, update }),
    pickedBy({ editor, update }),
  ]);
  if (given.kind === "refused") return given;
  if (picked.kind === "refused") return picked;
  if (isTooLate()) return refusedFor(TOO_LATE);
  const now = read();
  if (now.isSaving) return refusedFor(SAVING);
  return writeAtOnce({
    editor: now,
    update,
    revision,
    read: given.value,
    picked: picked.value,
  });
}
