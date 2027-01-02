/**
 * What changed between two saved versions of an online evaluation's evaluator, in the shape the
 * prompt module's version diff draws (copied from modules/prompt/browser prompt-version-diff.ts):
 * prose compared word by word, single settings as before and after. Pure.
 */

import { isInstantEvalJudgedModelId } from "@langwatch/model-provider-contract";
import {
  EXACT_CHECK_LABELS,
  EXACT_MATCH_CHOICES,
  isExactCheck,
  isMessagesJudge,
  type JudgeDraft,
  judgeOfEvaluator,
  judgePromptText,
  PII_ENTITY_CHOICES,
} from "@langwatch/monitor-contract/draft";

import { judgeModelNameOf } from "./decision-models.ts";
import { exactWordsOf } from "./online-evaluation-judged-on.ts";
import { exampleRowsOf, type ReviewExampleRow } from "./online-evaluation-review.ts";

export type VersionChangeStatus = "added" | "removed" | "changed";

export type VersionChange = Readonly<{
  /** Stable key for rendering, unique within one comparison. */
  key: string;
  label: string;
  status: VersionChangeStatus;
  /** "text" is prose read word by word; "value" is one setting read as before to after. */
  kind: "text" | "value";
  before: string;
  after: string;
}>;

/** The part of a saved version a comparison reads. */
export type EvaluatorVersionSnapshot = Readonly<{
  id: string;
  type: string;
  config: unknown;
  engine?: unknown;
  workflowId?: string | null;
}>;

/** How much of an example's judged text a comparison shows. */
const EXAMPLE_TEXT_SHOWN = 300;

const RESULT_LABELS = { pass_fail: "Pass or fail", score: "Score", category: "Category" } as const;
const ROLE_LABELS = { system: "System", user: "User", assistant: "Assistant" } as const;
const ENGINE_LABELS = {
  llm_judge: "LLM judge",
  decision: "Decision model",
  code: "Code",
  exact_match: EXACT_CHECK_LABELS.exact_match,
  text_rules: EXACT_CHECK_LABELS.text_rules,
  query: "Query result",
  pii: "PII detection",
  topics: "Topic clustering",
  specialised: "Another evaluator",
} as const;

/** A deterministic judge's parts: its result type, its column and whether a match fails. */
function withQueryFields(
  fields: Map<string, { label: string; kind: "text" | "value"; text: string }>,
  judge: JudgeDraft,
) {
  const { resultType, column, failOnMatch } = judge.query;
  const result = resultType === "score" ? "Score" : "Matched or No match";
  fields.set("result", { label: "Result", kind: "value", text: result });
  fields.set("column", { label: "Column", kind: "value", text: column });
  if (resultType === "matched") {
    const failOn = failOnMatch ? "Matched" : "No match";
    fields.set("failOn", { label: "Counts as a fail", kind: "value", text: failOn });
  }
  return fields;
}

/** A PII judge's parts: the kinds of personal data it looks for and the confidence it needs. */
function withPiiFields(
  fields: Map<string, { label: string; kind: "text" | "value"; text: string }>,
  judge: JudgeDraft,
) {
  const labels = new Map<string, string>(PII_ENTITY_CHOICES.map(({ key, label }) => [key, label]));
  const kinds = judge.pii.entities.map((key) => labels.get(key) ?? key).join(", ");
  fields.set("piiKinds", { label: "Looks for", kind: "value", text: kinds });
  const confidence = String(judge.pii.minThreshold);
  fields.set("piiConfidence", { label: "Confidence", kind: "value", text: confidence });
  return fields;
}

/** An exact check's parts: each switch of Exact match, or the rules one per line. */
function withExactFields(
  fields: Map<string, { label: string; kind: "text" | "value"; text: string }>,
  judge: JudgeDraft,
) {
  if (judge.engine === "text_rules") {
    const text = exactWordsOf({ check: judge.engine, checks: judge.exact });
    return fields.set("rules", { label: "Pass when", kind: "text", text });
  }
  for (const { key, label } of EXACT_MATCH_CHOICES) {
    fields.set(key, { label, kind: "value", text: judge.exact.match[key] ? "On" : "Off" });
  }
  return fields;
}

/** The prompt as compared: a messages judge's messages each under its role. */
function promptFieldText(judge: JudgeDraft): string {
  if (!isMessagesJudge(judge)) return judgePromptText(judge);
  return judge.messages
    .map(({ role, content }) => `${ROLE_LABELS[role]}:\n${content}`)
    .join("\n\n");
}

/** An example as compared: the start of what was judged, then the answer and the note. */
function exampleFieldText({
  text,
  expected,
  note,
}: Omit<ReviewExampleRow, "annotationId">): string {
  const judged =
    text.length > EXAMPLE_TEXT_SHOWN ? `${text.slice(0, EXAMPLE_TEXT_SHOWN)}...` : text;
  return [judged, [`Should be ${expected}`, note].filter(Boolean).join(". ")].join("\n");
}

/** The judge's model as compared: a decision model by its name, any other with its provider. */
function comparedModelOf({
  judge,
  isJudgeRouted,
}: {
  judge: JudgeDraft;
  isJudgeRouted: boolean;
}): string {
  if (judge.engine !== "decision" && judge.isOnProjectModel) return "The project's default model";
  const isNamed = judge.engine === "decision" || isInstantEvalJudgedModelId(judge.llmModel);
  return isNamed ? judgeModelNameOf({ judge, isJudgeRouted }) : judge.llmModel;
}

/** Each part of a judge a reader compares, as words; absent when the version does not have it. */
function fieldsOf({
  judge,
  isJudgeRouted,
}: {
  judge: JudgeDraft;
  isJudgeRouted: boolean;
}): Map<string, { label: string; kind: "text" | "value"; text: string }> {
  const fields = new Map<string, { label: string; kind: "text" | "value"; text: string }>();
  if (judge.engine)
    fields.set("engine", {
      label: "How to judge",
      kind: "value",
      text: ENGINE_LABELS[judge.engine],
    });
  if (judge.engine === "code") {
    fields.set("code", { label: "Code", kind: "text", text: judge.code });
    return fields;
  }
  if (judge.engine === "query") return withQueryFields(fields, judge);
  if (judge.engine === "pii") return withPiiFields(fields, judge);
  if (isExactCheck(judge.engine)) return withExactFields(fields, judge);
  if (judge.engine === "topics") return fields;
  fields.set("model", {
    label: "Model",
    kind: "value",
    text: comparedModelOf({ judge, isJudgeRouted }),
  });
  fields.set("result", { label: "Result", kind: "value", text: RESULT_LABELS[judge.resultType] });
  fields.set("prompt", { label: "Prompt", kind: "text", text: promptFieldText(judge) });
  if (judge.resultType === "category") {
    fields.set("answers", {
      label: "Answers",
      kind: "value",
      text: judge.categories
        .map((category) =>
          category.description ? `${category.name} (${category.description})` : category.name,
        )
        .join(", "),
    });
  }
  if (judge.resultType === "score") {
    fields.set("range", {
      label: "Score range",
      kind: "value",
      text: `${judge.scoreMin} to ${judge.scoreMax}`,
    });
  } else if (judge.failOn.length > 0) {
    fields.set("failOn", {
      label: "Counts as a fail",
      kind: "value",
      text: judge.failOn.join(", "),
    });
  }
  judge.questions.forEach((question) => {
    fields.set(`question:${question.id}`, {
      label: `Question ${question.id.replace(/_/g, " ")}`,
      kind: "text",
      text: question.instructions,
    });
  });
  if (judge.reasons.length > 0) {
    fields.set("reasons", {
      label: "Reasons on fail",
      kind: "value",
      text: judge.reasons.join(", "),
    });
  }
  exampleRowsOf([...judge.examples]).forEach(({ annotationId, ...example }) => {
    fields.set(`example:${annotationId}`, {
      label: "Example",
      kind: "text",
      text: exampleFieldText(example),
    });
  });
  return fields;
}

type Field = { label: string; kind: "text" | "value"; text: string };

/** A version's stored settings as text, for a judge the editor cannot read. */
function rawFieldsOf(version: EvaluatorVersionSnapshot): Map<string, Field> {
  const settings = {
    type: version.type,
    config: version.config ?? null,
    engine: version.engine ?? null,
    workflowId: version.workflowId ?? null,
  };
  return new Map([
    ["settings", { label: "Settings", kind: "text", text: JSON.stringify(settings, null, 2) }],
  ]);
}

function judgeOf(version: EvaluatorVersionSnapshot): JudgeDraft | undefined {
  const reading = judgeOfEvaluator(version);
  return reading.kind === "editable" ? reading.judge : undefined;
}

function statusOf({
  hadField,
  hasField,
}: {
  hadField: boolean;
  hasField: boolean;
}): VersionChangeStatus {
  if (!hadField) return "added";
  return hasField ? "changed" : "removed";
}

function fieldsOfVersion({
  version,
  judge,
  isJudgeRouted,
  isRaw,
}: {
  version: EvaluatorVersionSnapshot;
  judge: JudgeDraft | undefined;
  isJudgeRouted: boolean;
  isRaw: boolean;
}): Map<string, Field> {
  if (isRaw || !judge) return rawFieldsOf(version);
  return withKeptPiiSettings(fieldsOf({ judge, isJudgeRouted }), version);
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** The PII settings the body keeps but does not show, such as its language, as one field. */
function withKeptPiiSettings(
  fields: Map<string, Field>,
  version: EvaluatorVersionSnapshot,
): Map<string, Field> {
  if (!fields.has("piiKinds")) return fields;
  const settings = recordOf(recordOf(version.config).settings);
  const { entities: _entities, min_threshold: _threshold, ...kept } = settings;
  if (Object.keys(kept).length === 0) return fields;
  const text = JSON.stringify(kept, null, 2);
  return new Map([...fields, ["piiKept", { label: "Other settings", kind: "text", text }]]);
}

/** Whether two versions store different settings, the parts the editor does not show included. */
function storesDifferently(before: EvaluatorVersionSnapshot, after: EvaluatorVersionSnapshot) {
  return rawFieldsOf(before).get("settings")?.text !== rawFieldsOf(after).get("settings")?.text;
}

/** Every change from `before` to `after`, in the order the editor shows its parts. */
export function evaluatorVersionChanges({
  before,
  after,
  isJudgeRouted,
}: {
  before: EvaluatorVersionSnapshot | undefined;
  after: EvaluatorVersionSnapshot;
  /** Whether LangWatch's judge router answers for the organization, which names its models. */
  isJudgeRouted: boolean;
}): VersionChange[] {
  const read = changesOf({ before, after, isJudgeRouted, raw: false });
  // A change only in a setting the editor keeps but does not show reads from the stored settings.
  if (read.length === 0 && before && storesDifferently(before, after)) {
    return changesOf({ before, after, isJudgeRouted, raw: true });
  }
  return read;
}

function changesOf({
  before,
  after,
  isJudgeRouted,
  raw,
}: {
  before: EvaluatorVersionSnapshot | undefined;
  after: EvaluatorVersionSnapshot;
  isJudgeRouted: boolean;
  raw: boolean;
}): VersionChange[] {
  const afterJudge = judgeOf(after);
  const beforeJudge = before ? judgeOf(before) : undefined;
  // A judge the editor cannot read is compared by its stored settings, so a change still shows.
  const isRaw = raw || !afterJudge || (before !== undefined && !beforeJudge);
  const read = { isJudgeRouted, isRaw };
  const afterFields = fieldsOfVersion({ version: after, judge: afterJudge, ...read });
  const beforeFields = before
    ? fieldsOfVersion({ version: before, judge: beforeJudge, ...read })
    : new Map<string, Field>();
  const keys = [...new Set([...afterFields.keys(), ...beforeFields.keys()])];
  return keys.flatMap((key) => {
    const was = beforeFields.get(key);
    const now = afterFields.get(key);
    if (was?.text === now?.text) return [];
    const field = now ?? was;
    if (!field) return [];
    const status = statusOf({ hadField: !!was, hasField: !!now });
    return [
      {
        key,
        label: field.label,
        status,
        kind: field.kind,
        before: was?.text ?? "",
        after: now?.text ?? "",
      },
    ];
  });
}
