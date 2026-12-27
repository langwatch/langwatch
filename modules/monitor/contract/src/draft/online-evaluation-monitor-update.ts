/**
 * A change of the open draft sent under the API's field names: which fields it may still write
 * after what the member typed, and the draft with it written. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  monitorDailyCapUsdSchema,
  monitorEndRuleSchema,
  monitorEvaluatorLabelSchema,
  monitorQueryLevelSchema,
  type MonitorQueryLevel,
  monitorScheduleSchema,
} from "../index.ts";
import { batchItemOf } from "./online-evaluation-batch.ts";
import {
  acceptQuery,
  editJudge,
  setBatchItem,
  setDailyCap,
  setEndRule,
  setLabel,
  setLevel,
  setName,
  setSample,
  setSchedule,
  type ShownWords,
  writeQuery,
} from "./online-evaluation-draft-edits.ts";
import {
  type DraftIssue,
  type MonitorDraft,
  savedLevelOf,
} from "./online-evaluation-draft-fields.ts";
import type { DraftField, DraftRevision, EditorDraft } from "./online-evaluation-draft.ts";
import { endRuleDraftOf } from "./online-evaluation-end-rule.ts";
import { judgeOverSelection } from "./online-evaluation-judge-source.ts";
import {
  judgeAfterUpdate,
  judgeUpdateSchema,
  type JudgeAfterUpdate,
} from "./online-evaluation-judge-update.ts";
import type { JudgeDraft } from "./online-evaluation-judge.ts";
import { langyChangesOf } from "./online-evaluation-langy-changes.ts";
import type { QuerySelection } from "./online-evaluation-prompt-over-query.ts";
import type { SavedEvaluator } from "./online-evaluation-saved-evaluator.ts";
import type { NamedExpression } from "./online-evaluation-variable-rename.ts";

const monitorUpdatePayloadSchemaDefinition = z
  .strictObject({
    revision: z
      .string()
      .min(1)
      .describe("The revision from the last monitor.getState, monitor.update or monitor.preview."),
    name: z.string().trim().min(1).optional(),
    level: monitorQueryLevelSchema
      .optional()
      .describe('What one judged item is: "trace", "conversation", or "batch" on a schedule.'),
    query: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .optional()
      .describe(
        "One LangWatchQL statement over traces or conversations: SELECT the variables the judge reads, WHERE which items are judged. No LIMIT and no time bounds. Example: SELECT CapturedInput AS input, CapturedOutput AS output FROM traces WHERE has(Models, 'openai/gpt-5').",
      ),
    endRule: monitorEndRuleSchema
      .optional()
      .describe("When a conversation ends; only at conversation level."),
    schedule: monitorScheduleSchema.optional().describe("When a batch runs; only at batch level."),
    sample: z
      .number()
      .gt(0)
      .max(1)
      .optional()
      .describe("The share of matches judged, 0 to 1. A batch judges every match."),
    dailyCapUsd: monitorDailyCapUsdSchema
      .nullable()
      .optional()
      .describe("The most it may spend in a day, in USD; null for no cap."),
    evaluatorId: z
      .string()
      .min(1)
      .optional()
      .describe("An evaluator the project already has, run as it is. Not together with judge."),
    evaluatorLabel: monitorEvaluatorLabelSchema
      .nullable()
      .optional()
      .describe("The deploy label of the evaluator to follow; null for its latest version."),
    judge: judgeUpdateSchema.optional(),
  })
  .refine(({ judge, evaluatorId }) => judge === undefined || evaluatorId === undefined, {
    message: "Send judge or evaluatorId, not both.",
    path: ["evaluatorId"],
  })
  .refine(
    (sent) => Object.entries(sent).some(([name, one]) => name !== "revision" && one !== undefined),
    {
      message: "Send at least one field to change.",
    },
  )
  .describe(
    "Fill in the online evaluation editor the member has open. All fields land together or none do, each lit with Keep and Undo. Nothing is saved: the member presses Save. A field the member changed since the revision is never overwritten; the answer then says draft_changed and which.",
  );
export interface MonitorUpdatePayloadSchema extends Named<
  typeof monitorUpdatePayloadSchemaDefinition
> {}
export const monitorUpdatePayloadSchema: MonitorUpdatePayloadSchema =
  monitorUpdatePayloadSchemaDefinition;
export type MonitorUpdate = z.infer<typeof monitorUpdatePayloadSchema>;

/** A field of the update, by the name it is sent under. */
export type MonitorUpdateField = Exclude<keyof MonitorUpdate, "revision">;

/** The name the API has for a draft's field. */
export function apiFieldOf(
  field: DraftField,
): Exclude<MonitorUpdateField, "evaluatorId"> | "preconditions" {
  if (field.startsWith("judge.")) return "judge";
  return field as Exclude<DraftField, `judge.${string}`>;
}

export function sentFieldsOf(update: MonitorUpdate): MonitorUpdateField[] {
  const fields = Object.keys(update) as (keyof MonitorUpdate)[];
  return fields.flatMap((field) =>
    field === "revision" || update[field] === undefined ? [] : [field],
  );
}

const WHAT_IS_JUDGED = ["level", "query"];
const WHICH_JUDGE = ["judge", "evaluatorLabel"];

/** Fields that write one another: a level brings its query, a label belongs to one evaluator. */
const WRITTEN_WITH: Partial<Record<MonitorUpdateField, readonly string[]>> = {
  level: WHAT_IS_JUDGED,
  query: WHAT_IS_JUDGED,
  judge: WHICH_JUDGE,
  evaluatorId: WHICH_JUDGE,
  evaluatorLabel: WHICH_JUDGE,
};

/**
 * The fields sent that the member changed after the revision, by the names they are sent under.
 * What Langy itself wrote since is no reason to refuse; what the member wrote before it still is.
 */
export function changedSinceOf({
  draft,
  revision,
  update,
}: {
  draft: DraftRevision;
  /** The revision the update was written from. */
  revision: number;
  update: MonitorUpdate;
}): MonitorUpdateField[] {
  const langys = langyChangesOf(draft);
  const changed = Object.entries(draft.changedAt) as [DraftField, number][];
  const members = changed
    .filter(([field, at]) => {
      const langy = langys[field];
      return (langy ? (langy.from.changedAt[field] ?? 0) : at) > revision;
    })
    .map(([field]) => apiFieldOf(field) as string);
  return sentFieldsOf(update).filter((field) =>
    (WRITTEN_WITH[field] ?? [field]).some((name) => members.includes(name)),
  );
}

/** Fields the level the draft ends up at does not read. */
export function levelIssuesOf({
  update,
  level,
}: {
  update: MonitorUpdate;
  level: MonitorQueryLevel;
}): DraftIssue[] {
  const issues: DraftIssue[] = [];
  if (update.endRule !== undefined && level !== "conversation") {
    issues.push({ field: "endRule", message: "Only conversation level reads an end rule." });
  }
  if (update.schedule !== undefined && level !== "batch") {
    issues.push({ field: "schedule", message: "Only batch level runs on a schedule." });
  }
  if (update.sample !== undefined && level === "batch") {
    issues.push({ field: "sample", message: "A batch judges every match, so it has no sample." });
  }
  return issues;
}

/** The query, its level and when it runs as sent. The judge is fitted to it after. */
export function writeWhatUpdate({
  draft,
  update,
  shown,
}: {
  draft: EditorDraft;
  update: MonitorUpdate;
  /** What the words show of the query now, which a level sent alone carries over. */
  shown: ShownWords;
}): EditorDraft {
  const { level, query, schedule, endRule } = update;
  let next = draft;
  if (level !== undefined) next = setLevel({ draft: next, choice: level, shown });
  if (query !== undefined) {
    if (next.what.isBatch) next = setBatchItem({ draft: next, item: batchItemOf(query), shown });
    if (query !== next.what.query) next = writeQuery({ draft: next, query });
  }
  if (schedule !== undefined) next = setSchedule({ draft: next, schedule });
  if (endRule !== undefined) next = setEndRule({ draft: next, endRule: endRuleDraftOf(endRule) });
  return next;
}

function judgeSent({
  judge,
  update,
  picked,
  read,
}: {
  judge: JudgeDraft;
  update: MonitorUpdate;
  picked: SavedEvaluator | undefined;
  read: MonitorDraft["judge"];
}): JudgeAfterUpdate {
  if (update.judge) {
    return judgeAfterUpdate({ judge, update: update.judge, now: read?.config ?? {} });
  }
  if (!picked) return { kind: "judge", judge };
  return { kind: "judge", judge: { ...judge, engine: "specialised", saved: picked } };
}

export type MonitorUpdateWritten =
  | Readonly<{ kind: "written"; draft: EditorDraft }>
  | Readonly<{ kind: "refused"; issues: readonly DraftIssue[] }>;

/**
 * The draft with every field sent written, once its query was read: the judge is fitted to what
 * the query selects first, so a prompt sent beside a new query is taken as it is.
 */
export function writeMonitorUpdate({
  draft,
  update,
  shown,
  given,
  selection,
  picked,
  read,
}: {
  draft: EditorDraft;
  update: MonitorUpdate;
  shown: ShownWords;
  /** The variables the query, as sent, gives the judge. */
  given: readonly NamedExpression[];
  selection: QuerySelection;
  /** The evaluator `evaluatorId` names. */
  picked?: SavedEvaluator | undefined;
  /** The judge as Langy reads it: what it sends back as it was is no setting to refuse. */
  read: MonitorDraft["judge"];
}): MonitorUpdateWritten {
  const what = writeWhatUpdate({ draft, update, shown });
  const issues = levelIssuesOf({ update, level: savedLevelOf(what.what) });
  const fitted = acceptQuery({ draft: what, given, selection });
  const now = judgeOverSelection({ source: fitted.form.judge, selection });
  const sent = judgeSent({ judge: now, update, picked, read });
  if (sent.kind === "refused") issues.push({ field: "judge", message: sent.reason });
  if (sent.kind === "refused" || issues.length > 0) return { kind: "refused", issues };
  let next = editJudge({ draft: fitted, shown: now, next: sent.judge, selection });
  const { name, sample, dailyCapUsd: cap, evaluatorLabel: label } = update;
  if (name !== undefined) next = setName({ draft: next, name });
  if (sample !== undefined) next = setSample({ draft: next, sample });
  if (cap !== undefined) next = setDailyCap({ draft: next, dailyCap: cap ? String(cap) : "" });
  if (label !== undefined) next = setLabel({ draft: next, label: label ?? undefined });
  return { kind: "written", draft: next };
}
