/**
 * Everything a member can set in the online evaluation editor, held as one value, and the
 * revision each field last changed at. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { monitorQueryLevelOf } from "../index.ts";
import {
  batchItemOf,
  batchScheduleOf,
  newBatchMinuteOf,
  detectViewItem,
  type BatchSchedule,
} from "./online-evaluation-batch.ts";
import {
  DEFAULT_END_RULE,
  endRuleDraftOf,
  type EndRuleDraft,
} from "./online-evaluation-end-rule.ts";
import type { JudgeSource } from "./online-evaluation-judge-source.ts";
import type { JudgeDraft } from "./online-evaluation-judge.ts";
import {
  defaultPartsFor,
  printStatement,
  type EditorLevel,
  type QueryParts,
} from "./online-evaluation-query-words.ts";
import type { NamedExpression } from "./online-evaluation-variable-rename.ts";

/** One kept condition as the editor edits it; key and subkey only when the field reads them. */
export type KeptCondition = Readonly<{
  field: string;
  rule: string;
  value: string;
  key?: string;
  subkey?: string;
}>;

/** The conditions kept from an earlier setup: a list, or the stored `{}` of older rows, as is. */
export type KeptConditions =
  | Readonly<{ kind: "list"; conditions: readonly KeptCondition[] }>
  | Readonly<{ kind: "stored"; value: Record<string, unknown> }>;

/** The words a query was printed from, and the level its FROM reads. */
export type QueryWords = Readonly<{ parts: QueryParts; level: EditorLevel }>;

/** What to evaluate: the query, the level it runs at, and when a conversation or a batch ends. */
export type WhatDraft = Readonly<{
  /** What one judged item is: a trace or a conversation, at batch level too. */
  level: EditorLevel;
  isBatch: boolean;
  /** The query as the member wrote it or the words printed it. */
  query: string;
  /** Set while the words printed this very query. */
  words: QueryWords | undefined;
  /** The query each level had when it was left; picking the level again brings it back. */
  queryByLevel: Readonly<Record<string, string>>;
  endRule: EndRuleDraft;
  schedule: BatchSchedule;
  /** Whether this edits a saved evaluation, so no default query stands in for its own. */
  isSaved: boolean;
}>;

/** How to judge and the fields around it. */
export type FormDraft = Readonly<{
  name: string;
  judge: JudgeSource;
  /** The variables the judge was last fitted to; undefined until the query is first read. */
  fittedTo: readonly NamedExpression[] | undefined;
  /** The default model that filled in by itself, if one did. */
  filledModel: string | undefined;
  /** The share of matches judged, 0 to 1. */
  sample: number;
  /** The share an agent judge started on by itself, until a share is set by hand. */
  filledSample: number | undefined;
  /** As typed. */
  dailyCap: string;
  /** The deploy label the evaluation follows; undefined follows the latest version. */
  label: string | undefined;
  conditions: KeptConditions;
}>;

/** A field an edit can change, named as the API names it; each judge setting is its own. */
export type DraftField =
  | "name"
  | "level"
  | "query"
  | "endRule"
  | "schedule"
  | "sample"
  | "dailyCapUsd"
  | "preconditions"
  | "evaluatorLabel"
  | `judge.${keyof JudgeDraft}`;

/** The query's words when Langy wrote over it, which its light and Undo are drawn from. */
export type WordsBefore = Readonly<{
  /** The statement as a save would have sent it. */
  sent: string;
  parts: QueryParts;
  /** Whether the parts were read from that very statement, not from one before it. */
  isRead: boolean;
  isBeyondWords: boolean;
}>;

/** One field Langy wrote: the revision it wrote it at, and the draft Undo takes it back from. */
export type LangyChange = Readonly<{
  at: number;
  from: Readonly<{
    what: WhatDraft;
    /** Absent for a query tested on an evaluator's page. */
    form?: FormDraft | undefined;
    changedAt: DraftRevision["changedAt"];
  }>;
  words?: WordsBefore | undefined;
}>;

/** Which edit changed what: `revision` goes up by one with each edit that changed a field. */
export interface DraftRevision {
  readonly revision: number;
  readonly changedAt: Readonly<Partial<Record<DraftField, number>>>;
  /** What Langy wrote and nobody kept or undid; read it through `langyChangesOf`. */
  readonly langy?: Readonly<Partial<Record<DraftField, LangyChange>>>;
}

/** A draft of a query alone, as the evaluator page tests one. */
export type QueryDraft = DraftRevision & Readonly<{ what: WhatDraft }>;

/** The online evaluation editor's whole draft. */
export type EditorDraft = QueryDraft & Readonly<{ form: FormDraft }>;

export const UNCHANGED: DraftRevision = { revision: 0, changedAt: {} };

/** What a query draft opens on, as stored; what is left out opens on a new evaluation's default. */
export type OpenedQuery = Readonly<{
  projectId: string;
  /** Where the reader is, for the schedule of a batch that has none. */
  timezone: string;
  query?: string | undefined;
  /** As stored, such as `thread`. */
  level?: string | undefined;
  endRule?: unknown;
  schedule?: unknown;
  isSaved?: boolean;
}>;

/** The level a stored evaluation opens at; a batch's item is the view its query reads. */
function openedLevelOf({ level, query }: Pick<OpenedQuery, "level" | "query">) {
  const stored = monitorQueryLevelOf(level ?? "trace");
  if (stored === "batch") return { level: batchItemOf(query), isBatch: true };
  const item: EditorLevel = stored === "conversation" ? "conversation" : "trace";
  return { level: item, isBatch: false };
}

export function openedWhatOf({
  projectId,
  timezone,
  query,
  level,
  endRule,
  schedule,
  isSaved = false,
}: OpenedQuery): WhatDraft {
  const held = openedLevelOf({ level, query });
  const parts = defaultPartsFor(held.level);
  const isStored = endRule !== undefined && endRule !== null;
  return {
    ...held,
    query: query ?? printStatement(parts, held.level, { isBatch: held.isBatch }),
    words: query === undefined ? { parts, level: held.level } : undefined,
    queryByLevel: {},
    endRule: isStored ? endRuleDraftOf(endRule) : DEFAULT_END_RULE,
    schedule: batchScheduleOf({
      stored: schedule,
      newMinute: newBatchMinuteOf(projectId),
      timezone,
    }),
    isSaved,
  };
}

/** The level a query's variables belong to: the view it reads, or the level it runs at. */
export function variablesLevelOf({
  query,
  level,
}: Pick<WhatDraft, "query" | "level">): EditorLevel {
  return detectViewItem(query) ?? level;
}
