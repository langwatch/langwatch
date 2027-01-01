/**
 * What Langy wrote into a draft, field by field, until the member keeps it, undoes it or changes
 * the field. A correction the page makes by itself ends none of them. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { changedKeysOf, marked, withForm, withWhat } from "./online-evaluation-draft-marks.ts";
import type {
  DraftField,
  DraftRevision,
  EditorDraft,
  FormDraft,
  LangyChange,
  QueryDraft,
  WordsBefore,
} from "./online-evaluation-draft.ts";
import { judgeOverSelection, sourceAfterEdit } from "./online-evaluation-judge-source.ts";
import type { JudgeDraft } from "./online-evaluation-judge.ts";
import type { QuerySelection } from "./online-evaluation-prompt-over-query.ts";

export type LangyChanges = Readonly<Partial<Record<DraftField, LangyChange>>>;

type JudgeField = Extract<DraftField, `judge.${string}`>;

function entriesOf(changes: LangyChanges): [DraftField, LangyChange][] {
  return Object.entries(changes) as [DraftField, LangyChange][];
}

function isJudgeField(field: string): field is JudgeField {
  return field.startsWith("judge.");
}

/** The fields that still hold what Langy wrote. */
export function langyChangesOf({ changedAt, langy = {} }: DraftRevision): LangyChanges {
  return Object.fromEntries(entriesOf(langy).filter(([field, { at }]) => changedAt[field] === at));
}

function snapshotOf({ what, changedAt, ...rest }: QueryDraft): LangyChange["from"] {
  const { form } = rest as Partial<EditorDraft>;
  return { what, form, changedAt };
}

/**
 * An edit made by Langy: the fields it changed are held with what they were. A field Langy wrote
 * before and nobody kept goes back to what it was before the first of them.
 */
export function editAsLangy<Draft extends QueryDraft>({
  draft,
  words,
  to,
}: {
  draft: Draft;
  /** What the words showed of the query. */
  words: WordsBefore | undefined;
  to: (draft: Draft) => Draft;
}): Draft {
  const after = to(draft);
  const open = langyChangesOf(draft);
  const from = snapshotOf(draft);
  const written = changedKeysOf(draft.changedAt, after.changedAt).map((field) => {
    const at = after.changedAt[field] ?? after.revision;
    return [field, { ...(open[field] ?? { from, words }), at }];
  });
  if (written.length === 0) return after;
  return { ...after, langy: { ...open, ...Object.fromEntries(written) } };
}

/** The member keeps these fields as Langy wrote them; the same draft when none of them is lit. */
export function keepLangyChanges<Draft extends QueryDraft>({
  draft,
  fields,
}: {
  draft: Draft;
  fields: readonly DraftField[];
}): Draft {
  const open = entriesOf(langyChangesOf(draft));
  const left = open.filter(([field]) => !fields.includes(field));
  if (left.length === open.length) return draft;
  return { ...draft, langy: Object.fromEntries(left) };
}

type Undoing<Draft> = Readonly<{
  draft: Draft;
  /** Only the changes being undone. */
  open: LangyChanges;
}>;

/** Whether the level can go back: the query left in place has to be one written at that level. */
function isLevelLangys({ draft, open }: Undoing<QueryDraft>): boolean {
  const before = open.level?.from.what;
  if (!before) return false;
  const query = open.query?.from.what;
  if (!query) return draft.what.query === before.query;
  return query.level === before.level && query.isBatch === before.isBatch;
}

/** What Langy wrote of the query, its level and its timing that Undo can still take back. */
export function langyQueryChangesOf(draft: QueryDraft): LangyChanges {
  const { level, query, endRule, schedule } = langyChangesOf(draft);
  const open = { level, query, endRule, schedule };
  const undoable = { ...open, level: isLevelLangys({ draft, open }) ? level : undefined };
  return Object.fromEntries(entriesOf(undoable).filter(([, change]) => change !== undefined));
}

/** The query, its level and its timing as they were. */
function withWhatBefore<Draft extends QueryDraft>({ draft, open }: Undoing<Draft>): Draft {
  const [query, endRule, schedule] = [open.query, open.endRule, open.schedule];
  const level = isLevelLangys({ draft, open }) ? open.level?.from.what : undefined;
  return withWhat({
    draft,
    change: {
      ...(level
        ? { level: level.level, isBatch: level.isBatch, queryByLevel: level.queryByLevel }
        : {}),
      ...(query ? { query: query.from.what.query, words: query.from.what.words } : {}),
      ...(endRule ? { endRule: endRule.from.what.endRule } : {}),
      ...(schedule ? { schedule: schedule.from.what.schedule } : {}),
    },
  });
}

/** The fields around the judge, each by the name the form holds it under. */
const FORM_KEY_BY_FIELD = {
  name: "name",
  sample: "sample",
  dailyCapUsd: "dailyCap",
  preconditions: "conditions",
  evaluatorLabel: "label",
} as const satisfies Partial<Record<DraftField, keyof FormDraft>>;

function withFormBefore({ draft, open }: Undoing<EditorDraft>): EditorDraft {
  const fields = Object.keys(FORM_KEY_BY_FIELD) as (keyof typeof FORM_KEY_BY_FIELD)[];
  const before = fields.flatMap((field) => {
    const form = open[field]?.from.form;
    const key = FORM_KEY_BY_FIELD[field];
    return form ? [[key, form[key]]] : [];
  });
  // Whether the page or the member set the share goes back with it.
  const share = open.sample?.from.form;
  const form = { ...draft.form, filledSample: share?.filledSample };
  return withForm({
    draft: share ? { ...draft, form } : draft,
    change: Object.fromEntries(before) as Partial<FormDraft>,
  });
}

/**
 * Whether nothing changed the judge since this draft but what is being undone, with no setting the
 * member typed between two of Langy's writes.
 */
function isJudgeUntouchedSince({
  from,
  draft,
  open,
}: Undoing<EditorDraft> & { from: LangyChange["from"] }): boolean {
  const changed = changedKeysOf(from.changedAt, draft.changedAt).filter(isJudgeField);
  return changed.every((field) => {
    const before = open[field]?.from.changedAt;
    return before !== undefined && before[field] === from.changedAt[field];
  });
}

function latestOf({ changedAt }: LangyChange["from"]): number {
  return Math.max(0, ...Object.values(changedAt));
}

/** The judge's settings as they were; the texts still follow the query as it is now. */
function withJudgeBefore({
  draft,
  open,
  selection,
}: Undoing<EditorDraft> & { selection: QuerySelection }): EditorDraft {
  const fields = Object.keys(open).filter(isJudgeField);
  if (fields.length === 0) return draft;
  const [first] = fields
    .flatMap((field) => open[field]?.from ?? [])
    .toSorted((one, other) => latestOf(one) - latestOf(other));
  if (first?.form && isJudgeUntouchedSince({ from: first, draft, open })) {
    const { judge: source, fittedTo, filledModel } = first.form;
    // Langy writes no examples: the page's own corrections of them since then stay.
    const { examples } = draft.form.judge.judge;
    const judge = { ...source, judge: { ...source.judge, examples } };
    const form = { ...draft.form, judge, fittedTo, filledModel };
    return marked({ before: draft, after: { ...draft, form }, fields });
  }
  const settings = fields.flatMap((field) => {
    const source = open[field]?.from.form?.judge;
    const key = field.slice("judge.".length) as keyof JudgeDraft;
    return source ? [[key, judgeOverSelection({ source, selection: source.over })[key]]] : [];
  });
  const { judge: source } = draft.form;
  const now = judgeOverSelection({ source, selection });
  const next = { ...now, ...Object.fromEntries(settings) } as JudgeDraft;
  const judge = sourceAfterEdit({ source, next, selection });
  return marked({ before: draft, after: { ...draft, form: { ...draft.form, judge } }, fields });
}

function changesAmong({
  draft,
  fields,
}: {
  draft: QueryDraft;
  fields: readonly DraftField[];
}): LangyChanges {
  const open = entriesOf(langyChangesOf(draft)).filter(([field]) => fields.includes(field));
  return Object.fromEntries(open);
}

/** The query fields taken back to what they were before Langy, where they are still Langy's. */
export function undoLangyQuery<Draft extends QueryDraft>({
  draft,
  fields,
}: {
  draft: Draft;
  fields: readonly DraftField[];
}): Draft {
  const open = changesAmong({ draft, fields });
  return keepLangyChanges({ draft: withWhatBefore({ draft, open }), fields });
}

/** Fields taken back to what they were before Langy; one the member changed since is left. */
export function undoLangyChanges({
  draft,
  fields,
  selection,
}: {
  draft: EditorDraft;
  fields: readonly DraftField[];
  /** What the query gives the judge now. */
  selection: QuerySelection;
}): EditorDraft {
  const open = changesAmong({ draft, fields });
  const what = withWhatBefore({ draft, open });
  const form = withFormBefore({ draft: what, open });
  const before = withJudgeBefore({ draft: form, open, selection });
  return keepLangyChanges({ draft: before, fields });
}
