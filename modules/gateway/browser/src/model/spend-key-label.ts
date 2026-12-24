import { ONLINE_EVALUATION_SPEND_LABEL } from "@langwatch/gateway-contract";
import { z } from "zod";

/**
 * @see modules/gateway/specs/online-evaluation-budget-check.feature
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 * @see modules/data-privacy/specs/pii-redaction-billing.feature
 */

export interface SpendKeyLabelInput {
  row: { virtualKeyId: string; requestType: string; labels: string[]; metadata: string };
  virtualKeyName: string | undefined;
}

/** The label of each request type whose spend rows carry no virtual key of their own. */
const KEYLESS_REQUEST_TYPE_LABELS: ReadonlyMap<string, string> = new Map([
  ["instant_eval", "Instant Evals"],
  ["instant_eval_decision_model", "Own model"],
  ["pii_redaction", "PII redaction"],
]);

const onlineEvaluationSchema = z.object({ online_evaluation_name: z.string().min(1) });

/** The online evaluation's name on a row its judge call wrote; the row keeps metadata as text. */
function onlineEvaluationLabel({ labels, metadata }: SpendKeyLabelInput["row"]) {
  if (!labels.includes(ONLINE_EVALUATION_SPEND_LABEL)) return undefined;
  const named = z.string().transform(parsedJson).pipe(onlineEvaluationSchema).safeParse(metadata);
  return named.success ? `${named.data.online_evaluation_name} (online evaluation)` : undefined;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * A spend row without a virtual key names the online evaluation it was made for, else the request
 * type: an instant eval judgment, a judgment on an organization's own decision model and a PII
 * redaction model call carry no key of their own.
 */
export function spendKeyLabel({ row, virtualKeyName }: SpendKeyLabelInput): string {
  if (!row.virtualKeyId) {
    const label = onlineEvaluationLabel(row) ?? KEYLESS_REQUEST_TYPE_LABELS.get(row.requestType);
    if (label) return label;
  }
  return virtualKeyName ?? row.virtualKeyId;
}
