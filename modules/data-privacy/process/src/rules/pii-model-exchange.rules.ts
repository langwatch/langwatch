import { STRICT_PII_ENTITIES } from "@langwatch/redaction";

import type { PiiRedactionModelRequest } from "../channels/pii-model.channel.ts";

/** The route the PII model answers a batch on; the path is the model's wire format. */
export const PII_DETECTION_PATH = "/presidio/pii_detection/evaluate";

const PII_DETECTION_MIN_THRESHOLD = 0.5;

/**
 * The JSON body one batch is sent to the PII model as. Every known entity is named, the
 * unselected ones false: an omitted one takes the model's default, which is on for credit
 * cards, emails, phones and a few more.
 */
export function piiModelDetectionBody(
  input: Pick<PiiRedactionModelRequest, "texts" | "entities" | "minThreshold">,
): string {
  const selected = new Set(input.entities.map((name) => name.toLowerCase()));
  const known = STRICT_PII_ENTITIES.map((name) => name.toLowerCase());
  return JSON.stringify({
    data: input.texts.map((text) => ({ input: text })),
    settings: {
      entities: Object.fromEntries(
        [...new Set([...known, ...selected])].map((name) => [name, selected.has(name)]),
      ),
      min_threshold: input.minThreshold ?? PII_DETECTION_MIN_THRESHOLD,
    },
    env: {},
  });
}
