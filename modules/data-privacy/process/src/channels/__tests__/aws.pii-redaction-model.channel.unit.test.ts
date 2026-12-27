import type { InvokeCommand } from "@aws-sdk/client-lambda";
import { LangevalsPiiDetectionError } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { errorDetailOf, failureOutcomeOf } from "../../rules/pii-redaction-model.rules.ts";
import { AwsPiiRedactionModelChannel } from "../aws.pii-redaction-model.channel.ts";

const ARN =
  "arn:aws:lambda:eu-central-1:123456789012:function:langwatch-pii-redaction-model-all:live";
const SEPARATOR = "\u0000".repeat(8);
const ANSWER = JSON.stringify([
  { status: "processed", raw_response: { anonymized: "hi <PERSON>" } },
  { status: "skipped" },
]);

function framed({ status, body }: { status: number; body: string }): Uint8Array {
  return Buffer.from(`{"statusCode":${status},"headers":{}}${SEPARATOR}${body}`, "utf-8");
}

function channelAnswering(answer: { Payload?: Uint8Array; FunctionError?: string } | Error) {
  const sent: { command: InvokeCommand; abortSignal?: AbortSignal | undefined }[] = [];
  const lambda = {
    send: (command: InvokeCommand, options: { abortSignal?: AbortSignal }) => {
      sent.push({ command, abortSignal: options.abortSignal });
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  } as never;
  const channel = AwsPiiRedactionModelChannel.create({ lambda, functionArn: ARN });
  return { channel, sent };
}

const batch = (texts: readonly string[] = ["hi Ana", "nothing"]) => ({
  texts,
  entities: ["PERSON"],
  signal: new AbortController().signal,
});

describe("AwsPiiRedactionModelChannel", () => {
  describe("when the model answers a framed 2xx", () => {
    /** @scenario "The model's Lambda answer is read through the Web Adapter prelude" */
    it("invokes the alias with an HTTP event for the detection route and reads the body", async () => {
      const { channel, sent } = channelAnswering({
        Payload: framed({ status: 200, body: ANSWER }),
      });
      const request = batch();

      const outcome = await channel.detect(request);

      expect(outcome).toEqual({ kind: "detected", results: JSON.parse(ANSWER) });
      const input = sent[0]!.command.input;
      expect(input.FunctionName).toBe(ARN);
      expect(input.InvocationType).toBe("RequestResponse");
      const event = JSON.parse(
        typeof input.Payload === "string" ? input.Payload : "not a string payload",
      );
      expect(event).toMatchObject({
        rawPath: "/presidio/pii_detection/evaluate",
        requestContext: { http: { method: "POST" } },
        headers: { "content-type": "application/json" },
      });
      const body = JSON.parse(event.body);
      expect(body).toMatchObject({
        data: [{ input: "hi Ana" }, { input: "nothing" }],
        settings: { entities: { person: true, credit_card: false }, min_threshold: 0.5 },
        env: {},
      });
      expect(sent[0]!.abortSignal).toBe(request.signal);
    });

    /** @scenario "Split calls go to the model's one endpoint, each naming its context" */
    it("names each call's context on the event, single when the call names none", async () => {
      const { channel, sent } = channelAnswering({
        Payload: framed({ status: 200, body: ANSWER }),
      });

      await channel.detect(batch());
      await channel.detect(batch(), { context: "split" });

      const contextOf = (i: number) => {
        const payload = sent[i]!.command.input.Payload;
        return JSON.parse(typeof payload === "string" ? payload : "{}").headers?.[
          "x-langwatch-pii-call-context"
        ];
      };
      expect([contextOf(0), contextOf(1)]).toEqual(["single", "split"]);
    });

    it("sends nothing for an empty batch", async () => {
      const { channel, sent } = channelAnswering(new Error("must not invoke"));

      await expect(channel.detect(batch([]))).resolves.toEqual({ kind: "detected", results: [] });
      expect(sent).toHaveLength(0);
    });
  });

  describe("when the answer is not a framed 2xx with one result per text", () => {
    /** @scenario "The model's Lambda answer is read through the Web Adapter prelude" */
    it.each([
      ["no prelude delimiter", { Payload: Buffer.from(ANSWER, "utf-8") }, "malformed"],
      ["a 5xx status", { Payload: framed({ status: 503, body: '{"detail":"busy"}' }) }, "http_5xx"],
      [
        "a 4xx status",
        { Payload: framed({ status: 413, body: '{"detail":"too large"}' }) },
        "http_4xx",
      ],
      [
        "a prelude cut before its delimiter",
        { Payload: Buffer.from('{"statusCode":200', "utf-8") },
        "malformed",
      ],
      [
        "a body cut short",
        { Payload: framed({ status: 200, body: ANSWER.slice(0, 30) }) },
        "malformed",
      ],
      [
        "one result for two texts",
        { Payload: framed({ status: 200, body: '[{"status":"skipped"}]' }) },
        "malformed",
      ],
      ["an empty payload", {}, "malformed"],
      [
        "a function error",
        { FunctionError: "Unhandled", Payload: framed({ status: 200, body: ANSWER }) },
        "function_error",
      ],
    ])("refuses %s, naming the refusal as %s", async (_case, answer, detail) => {
      const { channel } = channelAnswering(answer);

      const refusal: unknown = await channel.detect(batch()).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(LangevalsPiiDetectionError);
      expect(errorDetailOf(refusal)).toBe(detail);
    });

    it("passes on an invoke the service refused, named by the status it answered", async () => {
      const denied = Object.assign(new Error("not authorized"), {
        name: "AccessDeniedException",
        $metadata: { httpStatusCode: 403 },
      });
      const broken = Object.assign(new Error("internal"), {
        name: "ServiceException",
        $metadata: { httpStatusCode: 500 },
      });

      const refusals = await Promise.all(
        [denied, broken].map((error) =>
          channelAnswering(error)
            .channel.detect(batch())
            .catch((refusal: unknown) => refusal),
        ),
      );

      expect(refusals[0]).toMatchObject({ name: "AccessDeniedException" });
      expect(refusals.map((refusal) => errorDetailOf(refusal))).toEqual(["http_4xx", "http_5xx"]);
    });

    it("names an invoke that never reached the service a network failure", async () => {
      const reset = Object.assign(new Error("socket hang up"), { name: "ECONNRESET" });
      const { channel } = channelAnswering(reset);

      const refusal: unknown = await channel.detect(batch()).catch((error: unknown) => error);

      expect(errorDetailOf(refusal)).toBe("network");
    });

    it("keeps a throttle's class name, so it still reads as throttled", async () => {
      const throttled = new Error("Rate exceeded");
      throttled.name = "TooManyRequestsException";
      const { channel } = channelAnswering(throttled);

      const refusal: unknown = await channel.detect(batch()).catch((error: unknown) => error);

      expect(failureOutcomeOf(refusal)).toBe("throttled");
    });
  });
});
