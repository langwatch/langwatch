/**
 * The draft in the API's field names, both ways: what the page's own save writes of each field, all
 * of them at once for code outside the page, and the draft a set of fields opens as. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import {
  decisionAsksSchema,
  deriveEvaluatorEngine,
  type EvaluatorEngine,
  isVerdictEngine,
  judgeFailOnSchema,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  monitorDailyCapUsdSchema,
  monitorEndRuleSchema,
  monitorEvaluatorLabelSchema,
  monitorQueryLevelSchema,
  type MonitorQueryLevel,
  monitorRestPreconditionsSchema,
  monitorScheduleSchema,
  TEMPLATE_DAILY_CAP_USD,
} from "../index.ts";
import { batchBoundingOf } from "./online-evaluation-batch.ts";
import { AGENT_JUDGE_START_SAMPLE } from "./online-evaluation-draft-edits.ts";
import {
  openedWhatOf,
  UNCHANGED,
  variablesLevelOf,
  type EditorDraft,
  type KeptCondition,
  type KeptConditions,
  type OpenedQuery,
  type WhatDraft,
} from "./online-evaluation-draft.ts";
import { endRuleOf } from "./online-evaluation-end-rule.ts";
import { judgeOverSelection, judgeSourceOf } from "./online-evaluation-judge-source.ts";
import {
  callsNoModel,
  DEFAULT_JUDGE,
  judgeOfEvaluator,
  judgeRunOf,
  judgeWriteOf,
  type JudgeBase,
  type JudgeDraft,
  type JudgeReading,
} from "./online-evaluation-judge.ts";
import type { SavedEvaluator } from "./online-evaluation-saved-evaluator.ts";

/** How to judge, as the evaluators API writes an evaluator. */
const monitorDraftJudgeSchema = z.object({
  type: z.enum(["evaluator", "code"]),
  config: z.record(z.string(), z.unknown()),
  failOn: judgeFailOnSchema.nullable().default(null),
  decisionAsks: decisionAsksSchema.nullable().default(null),
});
export type MonitorDraftJudge = z.infer<typeof monitorDraftJudgeSchema>;

/**
 * An online evaluation being written, under the names of its API fields. Unlike a save it may be
 * unfinished: a name or a query not written yet is empty.
 */
const monitorDraftSchemaDefinition = z.object({
  name: z.string(),
  level: monitorQueryLevelSchema,
  query: z.string().max(20_000),
  endRule: monitorEndRuleSchema.nullable(),
  schedule: monitorScheduleSchema.nullable(),
  sample: z.number().min(0).max(1),
  dailyCapUsd: monitorDailyCapUsdSchema.nullable(),
  preconditions: z.union([monitorRestPreconditionsSchema, z.record(z.string(), z.unknown())]),
  evaluatorId: z.string().min(1).nullable(),
  evaluatorLabel: monitorEvaluatorLabelSchema.nullable(),
  /** Null while none is picked, and for an evaluator that runs as it is. */
  judge: monitorDraftJudgeSchema.nullable(),
});
export interface MonitorDraftSchema extends Named<typeof monitorDraftSchemaDefinition> {}
export const monitorDraftSchema: MonitorDraftSchema = monitorDraftSchemaDefinition;
export type MonitorDraft = z.infer<typeof monitorDraftSchema>;

export const NO_CONDITIONS: KeptConditions = { kind: "list", conditions: [] };

/** What a save writes back: the list as edited, or the stored value untouched. */
export function sentConditionsOf(kept: KeptConditions): KeptCondition[] | Record<string, unknown> {
  return kept.kind === "list" ? [...kept.conditions] : kept.value;
}

/** The level a save writes and the server reads. */
export function savedLevelOf({
  level,
  isBatch,
}: Pick<WhatDraft, "level" | "isBatch">): MonitorQueryLevel {
  return isBatch ? "batch" : level;
}

export type DailyCapReading =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "amount"; usd: number }>
  | Readonly<{ kind: "invalid"; message: string }>;

/** The daily cap as typed: empty means none, else a dollar amount above zero. */
export function readDailyCap(text: string): DailyCapReading {
  const trimmed = text.trim().replace(/^\$/, "");
  if (trimmed.length === 0) return { kind: "none" };
  const usd = Number(trimmed);
  if (!Number.isFinite(usd)) return { kind: "invalid", message: "A daily cap is a dollar amount." };
  const parsed = monitorDailyCapUsdSchema.safeParse(usd);
  if (!parsed.success) {
    return { kind: "invalid", message: parsed.error.issues[0]?.message ?? "Check the daily cap." };
  }
  return { kind: "amount", usd: parsed.data };
}

/** Why a field cannot be written, by the API's name for it. */
export type DraftIssue = Readonly<{ field: string; message: string }>;

const AGENT_NEEDS_CAP =
  "An agent judge on every match needs a daily cap. Set one, or judge a share of the matches.";
/** A batch judges every match, so it has no share to lower. */
const AGENT_BATCH_NEEDS_CAP = "An agent judge in a batch needs a daily cap. Set one.";

/**
 * The daily cap a save writes. One that calls no model has none (ADR-247), and an agent judge on
 * every match must have one (ADR-293).
 */
export function sentDailyCapOf({
  dailyCap,
  judge,
  sample,
  isBatch,
}: {
  dailyCap: string;
  judge: JudgeDraft;
  /** The share of matches the save writes. */
  sample: number;
  isBatch: boolean;
}): {
  usd: number | null;
  /** Why the cap cannot be written; nothing else may be written then either. */
  issue: string | undefined;
} {
  const run = judgeRunOf(judge);
  if (callsNoModel(run)) return { usd: null, issue: undefined };
  const cap = readDailyCap(dailyCap);
  if (cap.kind === "none" && run.engine === "agent" && sample === 1) {
    return { usd: null, issue: isBatch ? AGENT_BATCH_NEEDS_CAP : AGENT_NEEDS_CAP };
  }
  return {
    usd: cap.kind === "amount" ? cap.usd : null,
    issue: cap.kind === "invalid" ? cap.message : undefined,
  };
}

/** The share of matches a save writes: a batch judges every item it matched (ADR-261). */
export function sentSampleOf({ isBatch, sample }: { isBatch: boolean; sample: number }): number {
  return isBatch ? 1 : sample;
}

/** What to evaluate under the API's names. */
export type SentWhat = Pick<MonitorDraft, "level" | "query" | "endRule" | "schedule">;

/** What to evaluate as sent: the fields its level does not read are null, so a save clears them. */
export function sentWhatOf(
  what: Pick<WhatDraft, "level" | "isBatch" | "query" | "endRule" | "schedule">,
): SentWhat {
  const { query, level, isBatch } = what;
  const sent = isBatch ? batchBoundingOf({ statement: query, item: level }).statement : query;
  const savedLevel = savedLevelOf(what);
  return {
    level: savedLevel,
    query: sent.trim(),
    endRule: savedLevel === "conversation" ? endRuleOf(what.endRule) : null,
    schedule: isBatch ? what.schedule : null,
  };
}

/** The judge as the page shows it, over the variables its query gives it. */
export function shownJudgeOf({
  draft,
  variables,
}: {
  draft: EditorDraft;
  /** Undefined until the query has parsed. */
  variables: readonly string[] | undefined;
}): JudgeDraft {
  const selection = { level: variablesLevelOf(draft.what), variables };
  return judgeOverSelection({ source: draft.form.judge, selection });
}

function buildJudgeFields({
  judge,
  variables,
  base,
}: {
  judge: JudgeDraft;
  variables: readonly string[];
  base: JudgeBase | undefined;
}): MonitorDraftJudge | null {
  if (judge.engine === null || judge.engine === "specialised") return null;
  const { type, config, failOn, decisionAsks } = judgeWriteOf({ judge, variables, base });
  return { type, config, failOn, decisionAsks };
}

/** The draft under the API's names, and what keeps those fields from being written. */
export type DraftWriting = Readonly<{ fields: MonitorDraft; issues: readonly DraftIssue[] }>;

/** The draft under the API's names; one with an issue is to show, not to write. */
export function monitorDraftOf({
  draft,
  variables,
  evaluatorId,
  base,
}: {
  draft: EditorDraft;
  /** The variables the judge is given; undefined until the query has parsed. */
  variables: readonly string[] | undefined;
  /** The evaluator an edit goes on running. */
  evaluatorId?: string | undefined;
  /** That evaluator as saved, whose settings the form does not show are kept. */
  base?: JudgeBase | undefined;
}): DraftWriting {
  const { what, form } = draft;
  const judge = shownJudgeOf({ draft, variables });
  const isPicked = judge.engine === "specialised";
  const sample = sentSampleOf({ isBatch: what.isBatch, sample: form.sample });
  const cap = sentDailyCapOf({
    dailyCap: form.dailyCap,
    judge,
    sample,
    isBatch: what.isBatch,
  });
  const fields = {
    ...sentWhatOf(what),
    name: form.name.trim(),
    sample,
    dailyCapUsd: cap.usd,
    preconditions: sentConditionsOf(form.conditions),
    evaluatorId: (isPicked ? judge.saved?.id : evaluatorId) ?? null,
    evaluatorLabel: form.label ?? null,
    judge: buildJudgeFields({ judge, variables: variables ?? [], base }),
  };
  return { fields, issues: cap.issue ? [{ field: "dailyCapUsd", message: cap.issue }] : [] };
}

function engineOf({ type, config, failOn, decisionAsks }: MonitorDraftJudge) {
  const read = deriveEvaluatorEngine({ type, config, isDecisionModel: isDecisionModelId });
  if (read.kind !== "derived") return undefined;
  const { engine } = read;
  if (!isVerdictEngine(engine)) return engine;
  const judged = { ...engine, ...(failOn ? { failOn } : {}) };
  const asks = engine.kind === "decision" ? decisionAsks : null;
  return { ...judged, ...asks } satisfies EvaluatorEngine;
}

/** The page's judge for one in the API's shape, or why the editor cannot hold it. */
export function judgeOfFields(judge: MonitorDraftJudge): JudgeReading {
  const { type, config } = judge;
  return judgeOfEvaluator({ id: "", type, config, engine: engineOf(judge) });
}

/** A judge as the draft opens on it. */
export type OpenedForm = Readonly<{
  name?: string | undefined;
  judge?: JudgeDraft | undefined;
  /** Whether a new evaluator is written, so an untouched prompt is today's default. */
  followsDefaults: boolean;
  sample?: number | undefined;
  /** Null for no cap; left out, the cap a new evaluation starts with. */
  dailyCapUsd?: number | null | undefined;
  label?: string | undefined;
  conditions?: KeptConditions | undefined;
}>;

/** The draft the editor opens with. */
export function openedDraftOf({
  query,
  form,
}: {
  query: OpenedQuery;
  form: OpenedForm;
}): EditorDraft {
  const what = openedWhatOf(query);
  const { judge = DEFAULT_JUDGE, followsDefaults, dailyCapUsd = TEMPLATE_DAILY_CAP_USD } = form;
  const startsOnShare =
    form.sample === undefined &&
    !what.isSaved &&
    !what.isBatch &&
    judgeRunOf(judge).engine === "agent";
  const filledSample = startsOnShare ? AGENT_JUDGE_START_SAMPLE : undefined;
  return {
    ...UNCHANGED,
    what,
    form: {
      name: form.name ?? "",
      judge: judgeSourceOf({ judge, level: variablesLevelOf(what), followsDefaults }),
      fittedTo: undefined,
      filledModel: undefined,
      sample: form.sample ?? filledSample ?? 1,
      filledSample,
      dailyCap: dailyCapUsd ? String(dailyCapUsd) : "",
      label: form.label,
      conditions: form.conditions ?? NO_CONDITIONS,
    },
  };
}

/** The draft a set of API fields opens as, or why the editor cannot hold their judge. */
export type FieldsReading =
  | Readonly<{
      kind: "draft";
      draft: EditorDraft;
      /** The evaluator as given: a write starts from it, so settings the form lacks are kept. */
      base: JudgeBase | undefined;
    }>
  | Extract<JudgeReading, { kind: "read_only" }>;

export function editorDraftOf({
  fields,
  projectId,
  timezone,
  evaluator,
}: {
  fields: MonitorDraft;
  projectId: string;
  timezone: string;
  /** The evaluator `evaluatorId` names, when it runs as it is. */
  evaluator?: SavedEvaluator | undefined;
}): FieldsReading {
  const reading = fields.judge ? judgeOfFields(fields.judge) : undefined;
  if (reading?.kind === "read_only") return reading;
  const picked: JudgeDraft | undefined = evaluator && {
    ...DEFAULT_JUDGE,
    engine: "specialised",
    saved: evaluator,
  };
  const { name, sample, dailyCapUsd, preconditions } = fields;
  const draft = openedDraftOf({
    query: { ...fields, projectId, timezone, query: fields.query },
    form: {
      name,
      sample,
      dailyCapUsd,
      followsDefaults: false,
      judge: reading?.judge ?? picked,
      label: fields.evaluatorLabel ?? undefined,
      conditions: Array.isArray(preconditions)
        ? { kind: "list", conditions: preconditions as readonly KeptCondition[] }
        : { kind: "stored", value: preconditions },
    },
  });
  return { kind: "draft", draft, base: reading?.base };
}
