/**
 * Plain words for a skip by the code it was stored with. A run older than the stored code names
 * it in its text only: "Instant Evals skipped this evaluation: nothing_to_judge".
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import {
  EVALUATION_PII_MODEL_MISSING_SKIP_REASON,
  EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON,
  EVALUATION_PII_PLAN_REQUIRED_SKIP_REASON,
} from "@langwatch/evaluation-contract";

const SKIP_REASON_WORDS: ReadonlyMap<string, string> = new Map([
  ["nothing_to_judge", "nothing to judge"],
  ["classifier_input_too_large", "too long to judge"],
  ["guardrail_stream_chunk", "only part of a streamed reply"],
  // Its stored text names the settings page by its path, where the page shows a button.
  ["pii_price_not_accepted", "an organization admin has to accept the price of PII checks"],
  [EVALUATION_PII_PLAN_REQUIRED_SKIP_REASON, "your plan doesn't include PII detection"],
  ["pii_not_chargeable", "your plan can't be charged for PII checks yet"],
  [EVALUATION_PII_MONTHLY_MAXIMUM_SKIP_REASON, "the monthly maximum for PII checks is reached"],
  [EVALUATION_PII_MODEL_MISSING_SKIP_REASON, "the PII model is not set up on this server"],
]);

/** The code stored beside a skip's text; absent on an older run, whose text is read instead. */
type StoredCode = Readonly<{ skipCode?: string | null | undefined }>;

/** A stored skip in plain words, when its code is one we know; null otherwise. */
export function skipReasonWordsOf(
  message: string | null | undefined,
  { skipCode }: StoredCode = {},
): string | null {
  const code = skipCode ?? message?.match(/skipped this evaluation: ([a-z_]+)\s*$/)?.[1];
  return code ? (SKIP_REASON_WORDS.get(code) ?? null) : null;
}

/** A reason row's text: the plain words, capitalised, or the stored text as it was written. */
export function reasonTextOf(message: string, stored: StoredCode = {}): string {
  const words = skipReasonWordsOf(message, stored);
  if (!words) return message;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** A skip the judge stored by a code; one with no words here is never shown as is. */
const CODED_SKIP = /skipped this evaluation: [a-z_]+\s*$/;
/** A run its daily cap or a budget stopped: the cause without when it evaluates again. */
const SPEND_SKIP = /^Skipped: (.+)\. It evaluates again .*$/;
const MISSING_FIELD_SKIP = /^This trace has no (.+), so the evaluator skipped it$/;

/** Why every run was skipped: the code's words, "no input" for a missing field, else its text. */
export function skipDetailOf(
  message: string | null | undefined,
  stored: StoredCode = {},
): string | null {
  const words = skipReasonWordsOf(message, stored);
  if (words) return words;
  const text = message?.trim().replace(/\.$/, "");
  if (!text || CODED_SKIP.test(text)) return null;
  const field = text.match(MISSING_FIELD_SKIP)?.[1];
  return field ? `no ${field}` : text.replace(SPEND_SKIP, "$1");
}
