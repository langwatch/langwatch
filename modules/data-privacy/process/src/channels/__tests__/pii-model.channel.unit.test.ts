import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpPiiModelChannel } from "../http/http.pii-model.channel.ts";
import { MemoryPiiModelChannel } from "../memory/memory.pii-model.channel.ts";
import { readPiiModelDetectionAnswer } from "../pii-model.channel.ts";

const ENDPOINT = "http://pii-redaction-model:8080";
const ANSWER = [
  { status: "processed", raw_response: { anonymized: "hi <PERSON>" } },
  { status: "skipped" },
];
const batch = (texts: readonly string[] = ["hi Ana", "nothing"]) => ({
  texts,
  entities: ["PERSON"],
  signal: new AbortController().signal,
});

/** A fetch that records every request and answers `status` with `body`. */
function stubFetch({ status = 200, body }: { status?: number; body: unknown }) {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  });
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readPiiModelDetectionAnswer", () => {
  describe("when the answer holds one result per text", () => {
    /** @scenario "A batch answered with the wrong number of results is refused" */
    it("reads the results in order", () => {
      expect(readPiiModelDetectionAnswer({ answer: ANSWER, expected: 2 })).toEqual(ANSWER);
    });
  });

  describe("when the answer holds fewer or more results than texts", () => {
    /** @scenario "A batch answered with the wrong number of results is refused" */
    it.each([1, 3])("refuses it when %i texts were sent", (expected) => {
      expect(() => readPiiModelDetectionAnswer({ answer: ANSWER, expected })).toThrow(
        expect.objectContaining({ name: "PiiRedactionModelError" }),
      );
    });
  });

  describe("when the answer is not a result list", () => {
    /** @scenario "A batch answered with the wrong number of results is refused" */
    it.each([{ detail: "busy" }, null, [{ status: "unknown" }]])("refuses %j", (answer) => {
      expect(() => readPiiModelDetectionAnswer({ answer, expected: 1 })).toThrow(
        expect.objectContaining({ name: "PiiRedactionModelError" }),
      );
    });
  });
});

describe("HttpPiiModelChannel", () => {
  describe("when the model answers 2xx", () => {
    /** @scenario "The analysis request is the one the service expects" */
    it("posts the batch to the model's detection route and reads one result per text", async () => {
      const sent = stubFetch({ body: ANSWER });
      const channel = HttpPiiModelChannel.create({ endpoint: ENDPOINT });

      const outcome = await channel.detect(batch());

      expect(outcome).toEqual({ kind: "detected", results: ANSWER });
      expect(sent[0]?.url).toBe(`${ENDPOINT}/presidio/pii_detection/evaluate`);
      expect(sent[0]?.init.method).toBe("POST");
      expect(JSON.parse(sent[0]?.init.body as string)).toMatchObject({
        data: [{ input: "hi Ana" }, { input: "nothing" }],
        settings: { entities: { person: true, credit_card: false }, min_threshold: 0.5 },
      });
    });

    /** @scenario "Split calls go to the model's one endpoint, each naming its context" */
    it("names each call's context in a header, single when the call names none", async () => {
      const sent = stubFetch({ body: ANSWER });
      const channel = HttpPiiModelChannel.create({ endpoint: ENDPOINT });

      await channel.detect(batch());
      await channel.detect(batch(), { context: "split" });

      const contextOf = (i: number) =>
        new Headers(sent[i]?.init.headers).get("x-langwatch-pii-call-context");
      expect([contextOf(0), contextOf(1)]).toEqual(["single", "split"]);
      expect(sent.map(({ url }) => url)).toEqual([sent[0]?.url, sent[0]?.url]);
    });
  });

  describe("when the model answers a non-2xx or the wrong number of results", () => {
    /** @scenario "A batch answered with the wrong number of results is refused" */
    it.each([
      { status: 503, body: { detail: "busy" } },
      { status: 200, body: [ANSWER[0]] },
    ])("refuses a $status answer of $body", async ({ status, body }) => {
      stubFetch({ status, body });
      const channel = HttpPiiModelChannel.create({ endpoint: ENDPOINT });

      await expect(channel.detect(batch())).rejects.toMatchObject({
        name: "PiiRedactionModelError",
      });
    });
  });

  describe("when the batch is empty or no address is set", () => {
    /** @scenario "Whether the model is configured is asked once" */
    it("sends nothing, answering whether a model is configured", async () => {
      const sent = stubFetch({ body: [] });

      await expect(
        HttpPiiModelChannel.create({ endpoint: ENDPOINT }).detect(batch([])),
      ).resolves.toEqual({ kind: "detected", results: [] });
      await expect(
        HttpPiiModelChannel.create({ endpoint: undefined }).detect(batch()),
      ).resolves.toEqual({ kind: "not_configured" });
      expect(sent).toEqual([]);
    });
  });
});

describe("MemoryPiiModelChannel", () => {
  /** @scenario "Split calls go to the model's one endpoint, each naming its context" */
  it("records every batch with its context and answers from its script", async () => {
    const channel = MemoryPiiModelChannel.create({ endpoint: ENDPOINT });
    channel.answerWith({ kind: "detected", results: [] });

    await channel.detect(batch([]));
    await channel.detect(batch(["hi Ana"]), { context: "split" });

    expect(channel.contexts).toEqual(["single", "split"]);
    expect(channel.batches.map((sent) => sent.texts)).toEqual([[], ["hi Ana"]]);
    await expect(channel.detect(batch(["again"]))).rejects.toThrow("no scripted PII model answer");
  });

  it("answers not configured where no endpoint is set", async () => {
    const channel = MemoryPiiModelChannel.create();

    await expect(channel.detect(batch())).resolves.toEqual({ kind: "not_configured" });
  });
});
