/**
 * What How to judge runs on, in the words Langy is asked with: a prompt, code, the kinds of
 * personal data, or the query. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { judgePromptText, type JudgeDraft } from "./online-evaluation-judge.ts";
import { PII_ENTITY_CHOICES, type PiiJudge } from "./online-evaluation-pii.ts";

export type JudgedOn = Readonly<{
  /** The line over `text` in the question. */
  heading: string;
  text: string;
  /** What Langy is asked to change. */
  change: string;
}>;

function piiWordsOf(pii: PiiJudge): string {
  const kinds = PII_ENTITY_CHOICES.filter(({ key }) => pii.entities.includes(key));
  const names = kinds.map(({ label }) => label).join(", ") || "none";
  return `Kinds of personal data: ${names}\nLowest confidence: ${pii.minThreshold}`;
}

/** What the engine picked reads its verdict from; the query for one with no words of its own. */
export function judgedOnOf({
  judge,
  statement,
}: {
  judge: JudgeDraft;
  statement: string;
}): JudgedOn {
  if (judge.engine === "llm_judge" || judge.engine === "decision") {
    return { heading: "The judge's prompt:", text: judgePromptText(judge), change: "the prompt" };
  }
  if (judge.engine === "code") {
    return { heading: "The judge's code:", text: judge.code, change: "the code" };
  }
  if (judge.engine === "pii") {
    return {
      heading: "PII detection looks for:",
      text: piiWordsOf(judge.pii),
      change: "what PII detection looks for",
    };
  }
  return { heading: "The query it reads:", text: statement, change: "the query" };
}
