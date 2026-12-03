/**
 * The PII redaction model's Lambda alias, invoked directly. The function runs the detection
 * route behind the Lambda Web Adapter, so the request is an HTTP event and the answer opens
 * with a status prelude. Anything but a framed 2xx with one result per text is a refusal.
 */
import { InvokeCommand, type LambdaClient } from "@aws-sdk/client-lambda";
import { readLwaResponsePayload } from "@langwatch/aws-client";

import { PII_DETECTION_PATH, piiModelDetectionBody } from "../rules/pii-model-exchange.rules.ts";
import type { ModelCallContext } from "../rules/pii-redaction-model.rules.ts";
import {
  type PiiModelChannel,
  readPiiModelDetectionAnswer,
  PiiRedactionModelError,
  type PiiRedactionModelOutcome,
  type PiiRedactionModelRequest,
} from "./pii-model.channel.ts";

export class AwsPiiRedactionModelChannel implements PiiModelChannel {
  /**
   * `lambda` must be built with `maxAttempts: 1`: a failed call fails the redaction step, which
   * the queue retries.
   */
  static create(input: {
    lambda: Pick<LambdaClient, "send">;
    functionArn: string;
  }): AwsPiiRedactionModelChannel {
    return new AwsPiiRedactionModelChannel(input.lambda, input.functionArn);
  }

  private constructor(
    private readonly lambda: Pick<LambdaClient, "send">,
    private readonly functionArn: string,
  ) {}

  async detect(
    input: PiiRedactionModelRequest,
    { context }: { context: ModelCallContext } = { context: "single" },
  ): Promise<PiiRedactionModelOutcome> {
    if (input.texts.length === 0) return { kind: "detected", results: [] };

    const payload = JSON.stringify({
      rawPath: PII_DETECTION_PATH,
      requestContext: { http: { method: "POST" } },
      headers: { "content-type": "application/json", "x-langwatch-pii-call-context": context },
      body: piiModelDetectionBody(input),
    });

    const response = await this.lambda.send(
      new InvokeCommand({
        FunctionName: this.functionArn,
        InvocationType: "RequestResponse",
        Payload: payload,
      }),
      { abortSignal: input.signal },
    );
    if (response.FunctionError) {
      throw new PiiRedactionModelError(`PII redaction model failed with ${response.FunctionError}`);
    }

    const { status, body } = readLwaResponsePayload(response.Payload);
    if (status === null) {
      throw new PiiRedactionModelError("PII redaction model answered with no status prelude");
    }
    if (status < 200 || status >= 300) {
      throw new PiiRedactionModelError(`PII redaction model answered ${status}`);
    }

    return {
      kind: "detected",
      results: readPiiModelDetectionAnswer({
        answer: parsedJson(body),
        expected: input.texts.length,
      }),
    };
  }
}

function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new PiiRedactionModelError("PII redaction model answered with a body that is not JSON");
  }
}
