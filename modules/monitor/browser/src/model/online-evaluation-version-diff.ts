/**
 * What changed between two saved versions of an online evaluation's evaluator, in the shape the
 * prompt module's version diff draws (copied from modules/prompt/browser prompt-version-diff.ts):
 * prose compared word by word, single settings as before and after. Pure.
 */
import { judgeOfEvaluator, type JudgeDraft } from "./online-evaluation-judge.ts";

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

const RESULT_LABELS = { pass_fail: "Pass or fail", score: "Score", category: "Category" } as const;
const ENGINE_LABELS = { llm_judge: "LLM judge", decision: "Decision model", code: "Code" } as const;

/** Each part of a judge a reader compares, as words; absent when the version does not have it. */
function fieldsOf(
  judge: JudgeDraft,
): Map<string, { label: string; kind: "text" | "value"; text: string }> {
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
  fields.set("model", {
    label: "Model",
    kind: "value",
    text: judge.engine === "decision" ? judge.decisionModel : judge.llmModel,
  });
  fields.set("result", { label: "Result", kind: "value", text: RESULT_LABELS[judge.resultType] });
  fields.set("prompt", { label: "Prompt", kind: "text", text: judge.prompt });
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
  return fields;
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

/** Every change from `before` to `after`, in the order the editor shows its parts. */
export function evaluatorVersionChanges({
  before,
  after,
}: {
  before: EvaluatorVersionSnapshot | undefined;
  after: EvaluatorVersionSnapshot;
}): VersionChange[] {
  const afterJudge = judgeOf(after);
  const beforeJudge = before ? judgeOf(before) : undefined;
  const afterFields = afterJudge ? fieldsOf(afterJudge) : new Map();
  const beforeFields = beforeJudge ? fieldsOf(beforeJudge) : new Map();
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
