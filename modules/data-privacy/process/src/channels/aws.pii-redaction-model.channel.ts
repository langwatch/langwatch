/**
 * The PII redaction model's Lambda alias, invoked directly. The function runs the detection
 * route behind the Lambda Web Adapter, so the request is an HTTP event and the answer opens
 * with a status prelude. Anything but a framed 2xx with one result per text is a refusal.
 */
import { InvokeCommand, type LambdaClient } from "@aws-sdk/client-lambda";
import { readLwaResponsePayload } from "@langwatch/aws-client";
import {
  LangevalsPiiDetectionError,
  type PiiDetectionOutcome,
  type PiiDetectionRequest,
} from "@langwatch/evaluation-contract";

import {
  PII_DETECTION_PATH,
  piiDetectionBody,
  readPiiDetectionAnswer,
} from "../rules/pii-detection-exchange.rules.ts";
import {
  httpStatusDetailOf,
  invokeFailureDetailOf,
  type ModelCallContext,
  withErrorDetail,
} from "../rules/pii-redaction-model.rules.ts";
import type { SplittingPiiRedactionModelChannel } from "./pii-redaction-model.channel.ts";

export class AwsPiiRedactionModelChannel implements SplittingPiiRedactionModelChannel {
  /** Each invocation runs on its own, so a span's pieces never queue (ADR-207 decision 8). */
  readonly splits = true;

  /** `lambda` must be built with `maxAttempts: 1`: a failed call falls back, it is not re-run. */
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
    input: PiiDetectionRequest,
    { context }: { context: ModelCallContext } = { context: "single" },
  ): Promise<PiiDetectionOutcome> {
    if (input.texts.length === 0) return { kind: "detected", results: [] };

    const payload = JSON.stringify({
      rawPath: PII_DETECTION_PATH,
      requestContext: { http: { method: "POST" } },
      headers: { "content-type": "application/json", "x-langwatch-pii-call-context": context },
      body: piiDetectionBody(input),
    });

    const response = await this.lambda
      .send(
        new InvokeCommand({
          FunctionName: this.functionArn,
          InvocationType: "RequestResponse",
          Payload: payload,
        }),
        { abortSignal: input.signal },
      )
      .catch((error: unknown) => {
        // Marked only: a timeout or a throttle is still told apart by its class name.
        if (!(error instanceof Error)) throw error;
        throw withErrorDetail({ error, detail: invokeFailureDetailOf(error) });
      });
    if (response.FunctionError) {
      throw withErrorDetail({
        error: new LangevalsPiiDetectionError(
          `PII redaction model failed with ${response.FunctionError}`,
        ),
        detail: "function_error",
      });
    }

    const { status, body } = readLwaResponsePayload(response.Payload);
    if (status === null) {
      throw new LangevalsPiiDetectionError("PII redaction model answered with no status prelude");
    }
    if (status < 200 || status >= 300) {
      throw withErrorDetail({
        error: new LangevalsPiiDetectionError(`PII redaction model answered ${status}`),
        detail: httpStatusDetailOf(status),
      });
    }

    return {
      kind: "detected",
      results: readPiiDetectionAnswer({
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
    throw new LangevalsPiiDetectionError(
      "PII redaction model answered with a body that is not JSON",
    );
  }
}
