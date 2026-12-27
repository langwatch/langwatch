/**
 * Every way the editor's draft changes. An edit marks the fields it changed; what the page
 * corrects by itself, such as a prompt that follows a renamed variable, marks none. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import type { BatchSchedule } from "./online-evaluation-batch.ts";
import { codeWithRename } from "./online-evaluation-code-names.ts";
import { withQueryColumnFor } from "./online-evaluation-deterministic.ts";
import type {
  DraftField,
  EditorDraft,
  FormDraft,
  KeptConditions,
  QueryDraft,
  QueryWords,
  WhatDraft,
} from "./online-evaluation-draft.ts";
import type { EndRuleDraft } from "./online-evaluation-end-rule.ts";
import {
  judgeOverSelection,
  sourceAfterEdit,
  sourceOverQuery,
  sourceWithRename,
  type JudgeSource,
} from "./online-evaluation-judge-source.ts";
import type { JudgeDraft } from "./online-evaluation-judge.ts";
import type { QuerySelection } from "./online-evaluation-prompt-over-query.ts";
import {
  partsAcrossLevels,
  printStatement,
  unreadPartsFor,
  type EditorLevel,
  type LevelChoice,
  type QueryParts,
} from "./online-evaluation-query-words.ts";
import type { SavedEvaluator } from "./online-evaluation-saved-evaluator.ts";
import { detectVariableRename, type NamedExpression } from "./online-evaluation-variable-rename.ts";

function isSame(one: unknown, other: unknown): boolean {
  return one === other || JSON.stringify(one) === JSON.stringify(other);
}

function whatFieldsOf({ level, isBatch, query, endRule, schedule }: WhatDraft) {
  return { level: [level, isBatch], query, endRule, schedule };
}

function formFieldsOf({ name, sample, dailyCap, conditions, label }: FormDraft) {
  return {
    name,
    sample,
    dailyCapUsd: dailyCap,
    preconditions: conditions,
    evaluatorLabel: label,
  };
}

/** The keys whose values differ between two objects of one shape. */
function changedKeysOf<Fields extends object>(
  before: Fields,
  after: Fields,
): (keyof Fields & string)[] {
  const keys = Object.keys({ ...before, ...after }) as (keyof Fields & string)[];
  return keys.filter((key) => !isSame(before[key], after[key]));
}

/** The draft with the fields an edit changed marked at a new revision; as it was for none. */
function marked<Draft extends QueryDraft>({
  before,
  after,
  fields,
}: {
  before: Draft;
  after: Draft;
  fields: readonly DraftField[];
}): Draft {
  if (fields.length === 0) return before;
  const revision = before.revision + 1;
  const marks = Object.fromEntries(fields.map((field) => [field, revision]));
  return { ...after, revision, changedAt: { ...before.changedAt, ...marks } };
}

function withWhat<Draft extends QueryDraft>({
  draft,
  change,
}: {
  draft: Draft;
  change: Partial<WhatDraft>;
}): Draft {
  const what = { ...draft.what, ...change };
  const fields = changedKeysOf(whatFieldsOf(draft.what), whatFieldsOf(what));
  // The same query printed from other words is another draft to draw, though no field changed.
  if (fields.length === 0 && !isSame(draft.what.words, what.words)) return { ...draft, what };
  return marked({ before: draft, after: { ...draft, what }, fields });
}

function withForm({
  draft,
  change,
}: {
  draft: EditorDraft;
  change: Partial<FormDraft>;
}): EditorDraft {
  const form = { ...draft.form, ...change };
  const fields = changedKeysOf(formFieldsOf(draft.form), formFieldsOf(form));
  return marked({ before: draft, after: { ...draft, form }, fields });
}

/** The query replaced, with the words it was printed from when it was. */
export function writeQuery<Draft extends QueryDraft>({
  draft,
  query,
  words,
}: {
  draft: Draft;
  query: string;
  words?: QueryWords | undefined;
}): Draft {
  return withWhat({ draft, change: { query, words } });
}

/** The query printed from edited words. */
export function editParts<Draft extends QueryDraft>({
  draft,
  parts,
}: {
  draft: Draft;
  parts: QueryParts;
}): Draft {
  const { level, isBatch } = draft.what;
  const query = printStatement(parts, level, { isBatch });
  return withWhat({ draft, change: { query, words: { parts, level } } });
}

/** The page's own correction: a field the judge reads, selected by the query. */
export function acceptParts<Draft extends QueryDraft>(input: {
  draft: Draft;
  parts: QueryParts;
}): Draft {
  const { query, words } = editParts(input).what;
  return { ...input.draft, what: { ...input.draft.what, query, words } };
}

/** What the words show of the query now, and whether they hold all of it. */
export type ShownWords = Readonly<{ parts: QueryParts; isEditableInWords: boolean }>;

type HeldLevel = Pick<WhatDraft, "level" | "isBatch">;

function levelKeyOf({ level, isBatch }: HeldLevel): string {
  return `${isBatch ? "batch:" : ""}${level}`;
}

/**
 * The query at another level: the one that level had, or the parts the new level keeps. A query
 * the words do not hold in full stays as the member wrote it, never half of it.
 */
function atLevel<Draft extends QueryDraft>({
  draft,
  next,
  shown,
}: {
  draft: Draft;
  next: HeldLevel;
  shown: ShownWords;
}): Draft {
  const { what } = draft;
  const [fromKey, toKey] = [levelKeyOf(what), levelKeyOf(next)];
  if (fromKey === toKey) return draft;
  if (!shown.isEditableInWords && what.query.trim().length > 0) {
    return withWhat({ draft, change: next });
  }
  const queryByLevel = { ...what.queryByLevel, [fromKey]: what.query };
  const had = queryByLevel[toKey];
  if (had !== undefined) {
    return withWhat({ draft, change: { ...next, queryByLevel, query: had, words: undefined } });
  }
  const parts = shown.isEditableInWords
    ? partsAcrossLevels({ parts: shown.parts, from: what.level, to: next.level })
    : unreadPartsFor({ level: next.level, isSaved: what.isSaved });
  const query = printStatement(parts, next.level, { isBatch: next.isBatch });
  const words = { parts, level: next.level };
  return withWhat({ draft, change: { ...next, queryByLevel, query, words } });
}

/** A trace, a conversation or a batch picked; a batch keeps the item it had. */
export function setLevel<Draft extends QueryDraft>({
  draft,
  choice,
  shown,
}: {
  draft: Draft;
  choice: LevelChoice;
  shown: ShownWords;
}): Draft {
  const { level } = draft.what;
  const next = choice === "batch" ? { level, isBatch: true } : { level: choice, isBatch: false };
  return atLevel({ draft, next, shown });
}

/** At batch level, what one judged item is. */
export function setBatchItem<Draft extends QueryDraft>({
  draft,
  item,
  shown,
}: {
  draft: Draft;
  item: EditorLevel;
  shown: ShownWords;
}): Draft {
  return atLevel({ draft, next: { level: item, isBatch: true }, shown });
}

export function setSchedule<Draft extends QueryDraft>({
  draft,
  schedule,
}: {
  draft: Draft;
  schedule: BatchSchedule;
}): Draft {
  return withWhat({ draft, change: { schedule } });
}

export function setEndRule<Draft extends QueryDraft>({
  draft,
  endRule,
}: {
  draft: Draft;
  endRule: EndRuleDraft;
}): Draft {
  return withWhat({ draft, change: { endRule } });
}

export function setName({ draft, name }: { draft: EditorDraft; name: string }): EditorDraft {
  return withForm({ draft, change: { name } });
}

export function setSample({ draft, sample }: { draft: EditorDraft; sample: number }): EditorDraft {
  return withForm({ draft, change: { sample } });
}

export function setDailyCap({
  draft,
  dailyCap,
}: {
  draft: EditorDraft;
  /** As typed. */
  dailyCap: string;
}): EditorDraft {
  return withForm({ draft, change: { dailyCap } });
}

export function setLabel({
  draft,
  label,
}: {
  draft: EditorDraft;
  label: string | undefined;
}): EditorDraft {
  return withForm({ draft, change: { label } });
}

export function setConditions({
  draft,
  conditions,
}: {
  draft: EditorDraft;
  conditions: KeptConditions;
}): EditorDraft {
  return withForm({ draft, change: { conditions } });
}

/**
 * The judge edited from the one that was shown. Only the settings that differ between the two are
 * applied, so a setting changed since it was drawn stays.
 */
export function editJudge({
  draft,
  shown,
  next,
  selection,
}: {
  draft: EditorDraft;
  shown: JudgeDraft;
  next: JudgeDraft;
  selection: QuerySelection;
}): EditorDraft {
  const keys = changedKeysOf(shown, next);
  if (keys.length === 0) return draft;
  const { judge: source } = draft.form;
  const now = judgeOverSelection({ source, selection });
  const edited = { ...now, ...Object.fromEntries(keys.map((key) => [key, next[key]])) };
  // The judge may hold what was set since it was drawn.
  const changed = changedKeysOf(now, edited);
  if (changed.length === 0) return draft;
  const judge = sourceAfterEdit({ source, next: edited, selection });
  return marked({
    before: draft,
    after: { ...draft, form: { ...draft.form, judge } },
    fields: changed.map((key) => `judge.${key}` as const),
  });
}

/** A renamed variable read under its new name by the prompt and the code. */
function withNewName({
  source,
  before,
  given,
}: {
  source: JudgeSource;
  before: readonly NamedExpression[] | undefined;
  given: readonly NamedExpression[];
}): JudgeSource {
  const rename = before && detectVariableRename({ before, after: given });
  if (!rename) return source;
  const code = codeWithRename({ code: source.judge.code, rename });
  return { ...sourceWithRename({ source, rename }), judge: { ...source.judge, code } };
}

/** A deterministic result column the query stopped selecting follows it to one it selects. */
function withSelectedColumn({
  source,
  selection,
  variables,
}: {
  source: JudgeSource;
  selection: QuerySelection;
  variables: readonly string[];
}): JudgeSource {
  if (source.judge.engine !== "query") return source;
  const query = withQueryColumnFor(source.judge.query, variables);
  if (query === source.judge.query) return source;
  const next = { ...judgeOverSelection({ source, selection }), query };
  return sourceAfterEdit({ source, next, selection });
}

/** The page's own correction: the judge fitted to the query read. The same draft when it fits. */
export function acceptQuery({
  draft,
  given,
  selection,
}: {
  draft: EditorDraft;
  /** The variables the judge is given. */
  given: readonly NamedExpression[];
  selection: QuerySelection;
}): EditorDraft {
  const { judge: held, fittedTo } = draft.form;
  const named = withNewName({ source: held, before: fittedTo, given });
  const over = sourceOverQuery({ source: named, selection });
  const variables = given.map((variable) => variable.name);
  const judge = withSelectedColumn({ source: over, selection, variables });
  const isFitted = fittedTo !== undefined && isSame(fittedTo, given);
  if (judge === held && isFitted) return draft;
  return { ...draft, form: { ...draft.form, judge, fittedTo: isFitted ? fittedTo : given } };
}

/** The page's own correction: a new LLM judge's empty model filled in with the project's own. */
export function fillModel({
  draft,
  model,
  selection,
}: {
  draft: EditorDraft;
  model: string;
  selection: QuerySelection;
}): EditorDraft {
  const { judge: source } = draft.form;
  if (source.judge.engine !== "llm_judge" || source.judge.llmModel !== "") return draft;
  const next = { ...judgeOverSelection({ source, selection }), llmModel: model };
  const judge = sourceAfterEdit({ source, next, selection });
  return { ...draft, form: { ...draft.form, judge, filledModel: model } };
}

/** The page's own correction: the picked evaluator as it was read again, edited elsewhere. */
export function acceptEvaluator({
  draft,
  saved,
}: {
  draft: EditorDraft;
  saved: SavedEvaluator;
}): EditorDraft {
  const { judge: source } = draft.form;
  const { engine, saved: held } = source.judge;
  if (engine !== "specialised" || held?.id !== saved.id || isSame(held, saved)) return draft;
  const judge = { ...source, judge: { ...source.judge, saved } };
  return { ...draft, form: { ...draft.form, judge } };
}

/** The page's own correction: the examples the judge holds once a save dropped some. */
export function replaceExamples({
  draft,
  examples,
}: {
  draft: EditorDraft;
  examples: JudgeDraft["examples"];
}): EditorDraft {
  const { judge: source } = draft.form;
  if (isSame(source.judge.examples, examples)) return draft;
  const judge = { ...source, judge: { ...source.judge, examples } };
  return { ...draft, form: { ...draft.form, judge } };
}
