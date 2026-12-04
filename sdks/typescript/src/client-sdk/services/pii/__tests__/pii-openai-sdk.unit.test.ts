/**
 * `wrapOpenAI` around the real OpenAI client: `APIPromise` and `Stream` helpers work, `parse` is
 * redacted and restored, other endpoints throw before sending. Only HTTP is doubled.
 */
import OpenAI from "openai";
import { describe, expect, it } from "vitest";

import { PiiUncoveredEndpointError, wrapOpenAI } from "../openai";
import { PiiSession } from "../session";
import { PiiEndpointDouble } from "./pii-endpoint-double";

type ModelAnswer = { json: unknown } | { sse: unknown[]; slow?: boolean };

/** An OpenAI client whose HTTP calls are answered from `answers`, in order. */
const modelDouble = (answers: ModelAnswer[]) => {
  const bodies: any[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const client = new OpenAI({
    apiKey: "sk-test",
    baseURL: "https://model.test/v1",
    maxRetries: 0,
    fetch: async (_input: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
      signals.push(init?.signal ?? undefined);
      const answer = answers.shift();
      if (!answer) throw new Error("the model double has no answer left");
      if ("json" in answer) {
        return new Response(JSON.stringify(answer.json), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const encoder = new TextEncoder();
      const events = [...answer.sse.map((chunk) => JSON.stringify(chunk)), "[DONE]"];
      const signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (answer.slow) await new Promise((resolve) => setTimeout(resolve, 20));
          if (signal?.aborted) {
            controller.error(new DOMException("The operation was aborted.", "AbortError"));
            return;
          }
          const event = events.shift();
          if (event === undefined) controller.close();
          else controller.enqueue(encoder.encode(`data: ${event}\n\n`));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    },
  });
  return { client, bodies, signals };
};

const completion = (message: Record<string, unknown>) => ({
  id: "c1",
  object: "chat.completion",
  created: 0,
  model: "m",
  choices: [{ index: 0, finish_reason: "stop", logprobs: null, message }],
});

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: "c1",
  object: "chat.completion.chunk",
  created: 0,
  model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
});

const redactedSession = async () => {
  const endpoint = new PiiEndpointDouble();
  const session = new PiiSession({ service: endpoint.service });
  await session.redactTexts(["Alice Smith alice@acme.com"]);
  return session;
};

const USER = [{ role: "user" as const, content: "Mail Alice Smith at alice@acme.com" }];

describe("wrapOpenAI with the OpenAI SDK, given a create call", () => {
  it("sends placeholders and keeps withResponse() and asResponse()", async () => {
    const answer = completion({ role: "assistant", content: "Mailed [NAME_1]" });
    const { client: raw, bodies } = modelDouble([
      { json: answer },
      { json: answer },
      { json: answer },
    ]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    const plain = await client.chat.completions.create({ model: "m", messages: USER });
    expect(plain.choices[0]!.message.content).toBe("Mailed Alice Smith");
    expect(bodies[0].messages[0].content).toBe("Mail [NAME_1] at [EMAIL_1]");

    const { data, response } = await client.chat.completions
      .create({ model: "m", messages: USER })
      .withResponse();
    expect(data.choices[0]!.message.content).toBe("Mailed Alice Smith");
    expect(response).toBeInstanceOf(Response);

    const rawResponse = await client.chat.completions
      .create({ model: "m", messages: USER })
      .asResponse();
    expect(rawResponse.status).toBe(200);
    expect(bodies.map((body) => body.messages[0].content)).toEqual([
      "Mail [NAME_1] at [EMAIL_1]",
      "Mail [NAME_1] at [EMAIL_1]",
      "Mail [NAME_1] at [EMAIL_1]",
    ]);
  });
});

describe("wrapOpenAI with the OpenAI SDK, given a parse call", () => {
  it("redacts the messages and restores content, parsed output and tool arguments", async () => {
    const { client: raw, bodies } = modelDouble([
      {
        json: completion({
          role: "assistant",
          content: '{"to": "[EMAIL_1]", "name": "[NAME_1]"}',
          refusal: null,
        }),
      },
    ]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    const result = await client.chat.completions.parse({
      model: "m",
      messages: USER,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "mail",
          strict: true,
          schema: {
            type: "object",
            properties: { to: { type: "string" }, name: { type: "string" } },
            required: ["to", "name"],
            additionalProperties: false,
          },
        },
      },
    });

    expect(bodies[0].messages[0].content).toBe("Mail [NAME_1] at [EMAIL_1]");
    expect(result.choices[0]!.message.parsed).toEqual({
      to: "alice@acme.com",
      name: "Alice Smith",
    });
    expect(JSON.parse(result.choices[0]!.message.content!)).toEqual({
      to: "alice@acme.com",
      name: "Alice Smith",
    });
  });
});

describe("wrapOpenAI with the OpenAI SDK, given placeholders in JSON keys and multi-line values", () => {
  it("restores a placeholder key in parsed output", async () => {
    const { client: raw } = modelDouble([
      {
        json: completion({
          role: "assistant",
          content: '{"cc":{"[EMAIL_1]":true}}',
          refusal: null,
        }),
      },
    ]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    const result = await client.chat.completions.parse({
      model: "m",
      messages: USER,
      response_format: {
        type: "json_schema",
        json_schema: { name: "cc", schema: { type: "object" } },
      },
    });

    expect(result.choices[0]!.message.parsed).toEqual({ cc: { "alice@acme.com": true } });
  });

  it("gives a tool a real line break for a multi-line value", async () => {
    const { client: raw, bodies } = modelDouble([
      {
        json: completion({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c2",
              type: "function",
              function: { name: "ship", arguments: '{"address":"[ADDRESS_1]"}' },
            },
          ],
        }),
      },
    ]);
    const client = wrapOpenAI(raw, {
      session: new PiiSession({ service: new PiiEndpointDouble().service }),
    });

    const answer = await client.chat.completions.create({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "ship", arguments: '{"address":"1 Main St\\nSpringfield"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "shipped" },
      ],
    });

    expect(bodies[0].messages[0].tool_calls[0].function.arguments).toBe(
      '{"address":"[ADDRESS_1]"}',
    );
    const toolCall = answer.choices[0]!.message.tool_calls![0]! as {
      function: { arguments: string };
    };
    expect(JSON.parse(toolCall.function.arguments)).toEqual({ address: "1 Main St\nSpringfield" });
  });
});

describe("wrapOpenAI with the OpenAI SDK, given a stream", () => {
  const chunks = [
    chunk({ role: "assistant", content: "Hi [NA" }),
    chunk({ content: "ME_1], done" }),
    chunk({}, "stop"),
  ];

  it("returns the SDK's Stream, so toReadableStream() reads restored chunks", async () => {
    const { client: raw } = modelDouble([{ sse: chunks }]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    const stream = await client.chat.completions.create({
      model: "m",
      messages: USER,
      stream: true,
    });
    expect(stream.controller).toBeInstanceOf(AbortController);

    const reader = stream.toReadableStream().getReader();
    const decoder = new TextDecoder();
    let lines = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      lines += decoder.decode(value);
    }
    const text = lines
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).choices[0].delta.content ?? "")
      .join("");
    expect(text).toBe("Hi Alice Smith, done");
  });

  it("keeps tee() and stops when controller.abort() is called", async () => {
    const { client: raw, signals } = modelDouble([{ sse: chunks }, { sse: chunks, slow: true }]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    const [left, right] = (
      await client.chat.completions.create({ model: "m", messages: USER, stream: true })
    ).tee();
    const read = async (stream: AsyncIterable<any>) => {
      let text = "";
      for await (const part of stream) text += part.choices[0]?.delta?.content ?? "";
      return text;
    };
    expect(await Promise.all([read(left), read(right)])).toEqual([
      "Hi Alice Smith, done",
      "Hi Alice Smith, done",
    ]);

    const slow = await client.chat.completions.create({ model: "m", messages: USER, stream: true });
    const seen: string[] = [];
    for await (const part of slow) {
      seen.push(part.choices[0]?.delta?.content ?? "");
      slow.controller.abort();
    }
    expect(seen.length).toBeLessThan(chunks.length);
    expect(signals[1]?.aborted).toBe(true);
  });
});

describe("wrapOpenAI with the OpenAI SDK, given an endpoint it does not redact", () => {
  it("throws before sending anything", async () => {
    const { client: raw, bodies } = modelDouble([]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    expect(() => client.responses.create({ model: "m", input: "Mail Alice Smith" })).toThrow(
      PiiUncoveredEndpointError,
    );
    expect(() => client.chat.completions.stream({ model: "m", messages: USER })).toThrow(
      PiiUncoveredEndpointError,
    );
    expect(() => client.embeddings.create({ model: "m", input: "Alice Smith" })).toThrow(
      PiiUncoveredEndpointError,
    );
    expect(() => client.completions.create({ model: "m", prompt: "Alice Smith" })).toThrow(
      PiiUncoveredEndpointError,
    );
    expect(bodies).toEqual([]);
  });

  it("denies by default: other namespaces and the raw request methods throw", async () => {
    const { client: raw, bodies } = modelDouble([]);
    const client = wrapOpenAI(raw, { session: await redactedSession() }) as any;
    const body = { body: { messages: USER } };

    const calls: [string, () => unknown][] = [
      [
        "fineTuning.jobs.create",
        () => client.fineTuning.jobs.create({ model: "m", training_file: "f" }),
      ],
      ["evals.create", () => client.evals.create({ name: "x" })],
      ["batches.create", () => client.batches.create({ input_file_id: "f" })],
      ["files.create", () => client.files.create({ file: "x", purpose: "batch" })],
      ["post", () => client.post("/chat/completions", body)],
      ["request", () => client.request({ method: "post", path: "/chat/completions", ...body })],
      ["get", () => client.get("/chat/completions")],
      ["put", () => client.put("/x", body)],
      ["patch", () => client.patch("/x", body)],
      ["delete", () => client.delete("/x")],
      ["chat.completions.list", () => client.chat.completions.list()],
      ["chat.completions.update", () => client.chat.completions.update("c1", { metadata: {} })],
    ];
    for (const [name, call] of calls) {
      expect(call, name).toThrow(PiiUncoveredEndpointError);
    }
    expect(bodies).toEqual([]);
  });

  it("passes models and plain values through", async () => {
    const { client: raw } = modelDouble([]);
    const client = wrapOpenAI(raw, { session: await redactedSession() });

    expect(client.models).toBe(raw.models);
    expect(client.apiKey).toBe("sk-test");
    expect(client.baseURL).toBe("https://model.test/v1");
    expect(client.maxRetries).toBe(0);
  });

  it("keeps a client made with withOptions() wrapped", async () => {
    const answer = completion({ role: "assistant", content: "Mailed [NAME_1]" });
    const { client: raw, bodies } = modelDouble([{ json: answer }]);
    const session = await redactedSession();
    const client = wrapOpenAI(raw, { session }).withOptions({ timeout: 1000 });

    const result = await client.chat.completions.create({ model: "m", messages: USER });
    expect(bodies[0].messages[0].content).toBe("Mail [NAME_1] at [EMAIL_1]");
    expect(result.choices[0]!.message.content).toBe("Mailed Alice Smith");
    expect(() => client.responses.create({ model: "m", input: "x" })).toThrow(
      PiiUncoveredEndpointError,
    );
  });
});
