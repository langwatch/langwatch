import {
  LangevalsPiiDetectionError,
  type PiiDetectionRequest,
} from "@langwatch/evaluation-contract";
import {
  type BatchEvaluationResult,
  batchEvaluationResultSchema,
} from "@langwatch/evaluator-contract";
import { NATIONAL_ID_PII_ENTITIES, PRESIDIO_STRICT_ENTITIES } from "@langwatch/redaction";

/** The route Presidio and the PII redaction model both answer a batch on. */
export const PII_DETECTION_PATH = "/presidio/pii_detection/evaluate";

const PII_DETECTION_MIN_THRESHOLD = 0.5;

/** Every switch the detection settings know, lower-cased as the service reads them. */
const KNOWN_ENTITY_SWITCHES: readonly string[] = [
  ...PRESIDIO_STRICT_ENTITIES,
  "BR_CPF",
  ...NATIONAL_ID_PII_ENTITIES,
].map((name) => name.toLowerCase());

/**
 * The JSON body one batch is sent as, whichever service answers it. Every known entity is
 * named, the unselected ones false: an omitted one takes the service's default, which is on
 * for credit cards, emails, phones, CPF and the national ID numbers.
 */
export function presidioDetectionBody(
  input: Pick<PiiDetectionRequest, "texts" | "entities" | "minThreshold">,
): string {
  const selected = new Set(input.entities.map((name) => name.toLowerCase()));
  return JSON.stringify({
    data: input.texts.map((text) => ({ input: text })),
    settings: {
      entities: Object.fromEntries(
        [...new Set([...KNOWN_ENTITY_SWITCHES, ...selected])].map((name) => [
          name,
          selected.has(name),
        ]),
      ),
      min_threshold: input.minThreshold ?? PII_DETECTION_MIN_THRESHOLD,
    },
    env: {},
  });
}

/** One result per text, in order, or a refusal: a short answer never passes as a clean one. */
export function readPresidioDetectionAnswer({
  answer,
  expected,
}: {
  answer: unknown;
  expected: number;
}): BatchEvaluationResult {
  const parsed = batchEvaluationResultSchema.safeParse(answer);
  if (!parsed.success || parsed.data.length !== expected) {
    throw new LangevalsPiiDetectionError(
      `Unexpected batch response: expected ${expected} results, got ${
        Array.isArray(answer) ? answer.length : "non-array"
      }`,
    );
  }

  return parsed.data;
}
