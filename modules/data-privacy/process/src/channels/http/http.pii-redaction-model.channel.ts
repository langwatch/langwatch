import {
  LangevalsPiiDetectionError,
  type PiiDetectionOutcome,
  type PiiDetectionRequest,
} from "@langwatch/evaluation-contract";
import { markForeignText } from "@langwatch/observability";

import {
  PII_DETECTION_PATH,
  piiDetectionBody,
  readPiiDetectionAnswer,
} from "../../rules/pii-detection-exchange.rules.ts";
import { httpStatusDetailOf, withErrorDetail } from "../../rules/pii-redaction-model.rules.ts";
import type { PiiRedactionModelChannel } from "../pii-redaction-model.channel.ts";

/** The model over HTTP: one inline JSON POST per batch, never staged. */
export class HttpPiiRedactionModelChannel implements PiiRedactionModelChannel {
  static create(input: { endpoint: string | undefined }): HttpPiiRedactionModelChannel {
    return new HttpPiiRedactionModelChannel(input.endpoint);
  }

  private constructor(private readonly endpoint: string | undefined) {}

  async detect(input: PiiDetectionRequest): Promise<PiiDetectionOutcome> {
    if (!this.endpoint) return { kind: "not_configured" };
    if (input.texts.length === 0) return { kind: "detected", results: [] };

    const response = await fetch(`${this.endpoint}${PII_DETECTION_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: piiDetectionBody(input),
      signal: input.signal,
    }).catch((error: unknown) => {
      // Marked only: an abort at the time cap is still told apart by its class name.
      throw error instanceof Error ? withErrorDetail({ error, detail: "network" }) : error;
    });
    if (!response.ok) {
      throw withErrorDetail({
        error: markForeignText(new LangevalsPiiDetectionError(await response.text())),
        detail: httpStatusDetailOf(response.status),
      });
    }

    const answer: unknown = await response.json().catch((error: unknown) => {
      // Only a body that is not JSON: an abort while it is read stays a timeout.
      throw error instanceof SyntaxError ? withErrorDetail({ error, detail: "malformed" }) : error;
    });
    return {
      kind: "detected",
      results: readPiiDetectionAnswer({ answer, expected: input.texts.length }),
    };
  }
}
