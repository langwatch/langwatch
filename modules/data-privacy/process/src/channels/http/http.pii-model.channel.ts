import { PII_DETECTION_PATH, piiModelDetectionBody } from "../../rules/pii-model-exchange.rules.ts";
import type { ModelCallContext } from "../../rules/pii-redaction-model.rules.ts";
import {
  type PiiModelChannel,
  readPiiModelDetectionAnswer,
  PiiRedactionModelError,
  type PiiRedactionModelOutcome,
  type PiiRedactionModelRequest,
} from "../pii-model.channel.ts";

/** The PII model at an HTTP address (a cluster or self-hosted service): one inline JSON POST. */
export class HttpPiiModelChannel implements PiiModelChannel {
  static create(input: { endpoint: string | undefined }): HttpPiiModelChannel {
    return new HttpPiiModelChannel(input.endpoint);
  }

  private constructor(private readonly endpoint: string | undefined) {}

  async detect(
    input: PiiRedactionModelRequest,
    { context }: { context: ModelCallContext } = { context: "single" },
  ): Promise<PiiRedactionModelOutcome> {
    if (!this.endpoint) return { kind: "not_configured" };
    if (input.texts.length === 0) return { kind: "detected", results: [] };

    const response = await fetch(`${this.endpoint}${PII_DETECTION_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-langwatch-pii-call-context": context },
      body: piiModelDetectionBody(input),
      signal: input.signal,
    });
    if (!response.ok) {
      throw new PiiRedactionModelError(await response.text());
    }

    const answer: unknown = await response.json();
    return {
      kind: "detected",
      results: readPiiModelDetectionAnswer({ answer, expected: input.texts.length }),
    };
  }
}
