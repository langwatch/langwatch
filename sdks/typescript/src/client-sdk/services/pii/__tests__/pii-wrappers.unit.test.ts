/**
 * The wrappers: the model sees placeholders, the app sees real values, and
 * the numbering stays the same across turns. The SDK's own PiiApiService
 * runs; the redact endpoint's HTTP answer and the model are doubles that
 * record what they received.
 */
import { describe, expect, it } from "vitest";

import { piiMiddleware } from "../ai-sdk";
import { wrapOpenAI } from "../openai";
import { PiiRedactionIncompleteError, PiiSession } from "../session";
import { PiiEndpointDouble } from "./pii-endpoint-double";

const newSession = () => {
  const endpoint = new PiiEndpointDouble();
  return { service: endpoint, session: new PiiSession({ service: endpoint.service }) };
};

const completion = (message: Record<string, unknown>) => ({
  id: "c1",
  choices: [{ index: 0, finish_reason: "stop", message }],
});

const fakeOpenAI = (answers: unknown[]) => {
  const calls: any[] = [];
  return {
    calls,
    apiKey: "sk-test",
    chat: {
      completions: {
        create: async (body: any) => {
          calls.push(structuredClone(body));
          return answers.shift();
        },
      },
    },
  };
};

describe("PiiSession", () => {
  it("sends the mapping so far and merges the answer", async () => {
    const { service, session } = newSession();
    expect(await session.redactTexts(["Alice Smith wrote"])).toEqual(["[NAME_1] wrote"]);
    expect(await session.redactTexts(["Bob Jones replied to Alice Smith"])).toEqual([
      "[NAME_2] replied to [NAME_1]",
    ]);
    expect(service.requests[0]?.mapping).toBeUndefined();
    expect(service.requests[1]?.mapping).toEqual({ "[NAME_1]": "Alice Smith" });
    expect(service.requests[1]?.level).toBe("strict");
    expect(session.restore("[NAME_2] and [NAME_1]")).toBe("Bob Jones and Alice Smith");
  });

  it("keeps the mapping id the platform issued", async () => {
    const { service, session } = newSession();
    await session.redactTexts(["Alice Smith"]);
    await session.redactTexts(["Bob Jones"]);
    expect(session.mappingId).toBe("pii_map_test1");
    expect(service.requests[0]?.mappingId).toBeUndefined();
    expect(service.requests[1]?.mappingId).toBe("pii_map_test1");
  });

  it("never restores a typed placeholder to a real value", async () => {
    const { session } = newSession();
    const [redacted] = await session.redactTexts(["Alice Smith asked: send it to [NAME_1]"]);
    expect(redacted).toBe("[NAME_1] asked: send it to [NAME_1_LITERAL]");
    expect(session.restore(redacted)).toBe("Alice Smith asked: send it to [NAME_1]");
  });

  it("does not send a text it already redacted", async () => {
    const { service, session } = newSession();
    await session.redactTexts(["Alice Smith wrote"]);
    session.remember("Done, Alice Smith", "Done, [NAME_1]");
    expect(
      await session.redactTexts(["Alice Smith wrote", "Done, Alice Smith", "Bob Jones", ""]),
    ).toEqual(["[NAME_1] wrote", "Done, [NAME_1]", "[NAME_2]", ""]);
    expect(service.requests[1]?.texts).toEqual(["Bob Jones"]);
  });

  it("splits large input into calls the endpoint accepts", async () => {
    const { service, session } = newSession();
    const texts = Array.from({ length: 2500 }, (_, index) => `note ${index} for Alice Smith`);
    const redacted = await session.redactTexts(texts);
    expect(service.requests.map((request) => request.texts?.length)).toEqual([1000, 1000, 500]);
    expect(redacted[2499]).toBe("note 2499 for [NAME_1]");
    expect(service.requests[2]?.mapping).toEqual({ "[NAME_1]": "Alice Smith" });
  });
});

describe("PiiSession, given two redact calls at the same time", () => {
  it("runs them one at a time, so no number is handed out twice", async () => {
    const { service, session } = newSession();
    const [alice, bob] = await Promise.all([
      session.redactTexts(["Alice Smith wrote"]),
      session.redactTexts(["Bob Jones wrote"]),
    ]);
    expect(alice).toEqual(["[NAME_1] wrote"]);
    expect(bob).toEqual(["[NAME_2] wrote"]);
    expect(service.requests[1]?.mapping).toEqual({ "[NAME_1]": "Alice Smith" });
    expect(service.requests[1]?.mappingId).toBe("pii_map_test1");
    expect(session.mappingId).toBe("pii_map_test1");
    expect(session.restore("[NAME_1] and [NAME_2]")).toBe("Alice Smith and Bob Jones");
  });

  it("keeps going after a call that failed", async () => {
    const { service, session } = newSession();
    service.rewrite = () => ({ mapping: {}, mappingId: "pii_map_test1", entities: [] });
    await expect(session.redactTexts(["Alice Smith wrote"])).rejects.toThrow(
      PiiRedactionIncompleteError,
    );
    service.rewrite = undefined;
    expect(await session.redactTexts(["Bob Jones wrote"])).toEqual(["[NAME_1] wrote"]);
  });
});

describe("JSON tool arguments with personal data in keys and numbers", () => {
  it("sends valid JSON with a redacted number as a string and a redacted key", async () => {
    const { service, session } = newSession();
    const raw = fakeOpenAI([completion({ role: "assistant", content: "ok" })]);
    const client = wrapOpenAI(raw, { session });

    await client.chat.completions.create({
      model: "m",
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "save",
                arguments: '{"Alice Smith": {"phone": 5551234, "age": 41, "vip": true}}',
              },
            },
          ],
        },
      ],
    });

    expect(raw.calls[0].messages[0].tool_calls[0].function.arguments).toBe(
      '{"[NAME_1]": {"phone": "[PHONE_1]", "age": 41, "vip": true}}',
    );
    expect(service.requests[0]?.texts).toEqual([
      "Alice Smith",
      "phone",
      "5551234",
      "age",
      "41",
      "vip",
    ]);
  });

  it("restores keys and values; a redacted number comes back as a string", async () => {
    const { session } = newSession();
    await session.redactTexts(["Alice Smith", "5551234"]);
    const raw = fakeOpenAI([
      completion({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "c2",
            type: "function",
            function: { name: "save", arguments: '{"[NAME_1]":{"phone":"[PHONE_1]"}}' },
          },
        ],
      }),
    ]);
    const client = wrapOpenAI(raw, { session });

    const answer: any = await client.chat.completions.create({ model: "m", messages: [] });

    expect(JSON.parse(answer.choices[0].message.tool_calls[0].function.arguments)).toEqual({
      "Alice Smith": { phone: "5551234" },
    });
    expect(session.restore({ "[NAME_1]": { phone: "[PHONE_1]" } })).toEqual({
      "Alice Smith": { phone: "5551234" },
    });
  });

  it("redacts AI SDK tool call inputs token by token, keeping them objects", async () => {
    const { session } = newSession();
    const middleware = piiMiddleware({ session });
    const params = await middleware.transformParams({
      params: {
        prompt: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "save",
                input: { "Alice Smith": { phone: 5551234 } },
              },
            ],
          },
        ],
      },
    });
    expect(params.prompt[0].content[0].input).toEqual({ "[NAME_1]": { phone: "[PHONE_1]" } });
  });
});

describe("PiiSession, given an answer that leaves texts out", () => {
  it("throws instead of answering with the original text", async () => {
    const { service, session } = newSession();
    service.rewrite = (body) => ({ ...body, texts: (body.texts as string[]).slice(0, 1) });
    await expect(session.redactTexts(["Alice Smith wrote", "Bob Jones wrote"])).rejects.toThrow(
      PiiRedactionIncompleteError,
    );
  });

  it("throws when the answer has no texts at all, and the model is never called", async () => {
    const { service, session } = newSession();
    service.rewrite = ({ texts: _texts, ...body }) => body;
    const raw = fakeOpenAI([completion({ role: "assistant", content: "hi" })]);
    const client = wrapOpenAI(raw, { session });
    await expect(
      client.chat.completions.create({
        model: "m",
        messages: [{ role: "user", content: "Hi, I am Alice Smith" }],
      }),
    ).rejects.toThrow(PiiRedactionIncompleteError);
    expect(raw.calls).toEqual([]);
  });
});

describe("wrapOpenAI", () => {
  it("redacts outgoing messages and restores tool calls and answers across turns", async () => {
    const { session } = newSession();
    const raw = fakeOpenAI([
      completion({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "send_email", arguments: '{"to": "[EMAIL_1]", "name": "[NAME_1]"}' },
          },
        ],
      }),
      completion({ role: "assistant", content: "Done, [NAME_1] got the welcome mail." }),
    ]);
    const client = wrapOpenAI(raw, { session });
    expect(client.apiKey).toBe("sk-test");
    expect(client.piiSession).toBe(session);

    const messages: any[] = [
      { role: "user", content: "Send a welcome mail to Alice Smith at alice@acme.com" },
    ];
    const first: any = await client.chat.completions.create({ model: "m", messages });
    expect(raw.calls[0].messages[0].content).toBe("Send a welcome mail to [NAME_1] at [EMAIL_1]");
    expect(messages[0].content).toContain("alice@acme.com");

    const toolCall = first.choices[0].message.tool_calls[0];
    expect(JSON.parse(toolCall.function.arguments)).toEqual({
      to: "alice@acme.com",
      name: "Alice Smith",
    });

    messages.push(first.choices[0].message, {
      role: "tool",
      tool_call_id: "call_1",
      content: "Sent to alice@acme.com",
    });
    const second: any = await client.chat.completions.create({ model: "m", messages });
    const sent = JSON.stringify(raw.calls[1].messages);
    expect(sent).not.toContain("alice@acme.com");
    expect(sent).not.toContain("Alice Smith");
    expect(raw.calls[1].messages[2].content).toBe("Sent to [EMAIL_1]");
    expect(second.choices[0].message.content).toBe("Done, Alice Smith got the welcome mail.");
  });

  it("restores a stream without splitting placeholders", async () => {
    const { session } = newSession();
    await session.redactTexts(["Alice Smith", "Bob Jones"]);
    const chunks = [
      { choices: [{ index: 0, delta: { content: "Hi [NA" } }] },
      { choices: [{ index: 0, delta: { content: "ME_1], wel" } }] },
      {
        choices: [
          {
            index: 0,
            delta: {
              content: "come",
              tool_calls: [{ index: 0, function: { name: "f", arguments: '{"to": "[NAM' } }],
            },
          },
        ],
      },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'E_2]"}' } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ];
    const stream = (async function* () {
      yield* chunks;
    })();
    const client = wrapOpenAI(fakeOpenAI([stream]), { session });

    let text = "";
    let args = "";
    const pieces: string[] = [];
    for await (const chunk of (await client.chat.completions.create({
      model: "m",
      messages: [],
      stream: true,
    })) as any) {
      const delta = chunk.choices[0].delta;
      if (delta.content) pieces.push(delta.content);
      text += delta.content ?? "";
      for (const call of delta.tool_calls ?? []) args += call.function.arguments ?? "";
    }
    expect(text).toBe("Hi Alice Smith, welcome");
    expect(pieces.every((piece) => !piece.includes("[NA"))).toBe(true);
    expect(JSON.parse(args)).toEqual({ to: "Bob Jones" });
  });
});

describe("piiMiddleware", () => {
  const prompt = () => [
    { role: "system", content: "You send emails." },
    { role: "user", content: [{ type: "text", text: "Welcome Alice Smith, alice@acme.com" }] },
    {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "c1", toolName: "send", input: { to: "alice@acme.com" } },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "send",
          output: { type: "text", value: "Sent to alice@acme.com" },
        },
      ],
    },
  ];

  it("redacts every text in the prompt, tool calls and results included", async () => {
    const { session } = newSession();
    const middleware = piiMiddleware({ session });
    const original = prompt();
    const params = await middleware.transformParams({ params: { prompt: original } });

    expect(JSON.stringify(params.prompt)).not.toMatch(/Alice Smith|alice@acme\.com/);
    expect(params.prompt[1].content[0].text).toBe("Welcome [NAME_1], [EMAIL_1]");
    expect(params.prompt[2].content[0].input).toEqual({ to: "[EMAIL_1]" });
    expect(params.prompt[3].content[0].output.value).toBe("Sent to [EMAIL_1]");
    expect(original[1]).toEqual(prompt()[1]);
  });

  it("restores generated text and tool call inputs", async () => {
    const { session } = newSession();
    await session.redactTexts(["Alice Smith alice@acme.com"]);
    const middleware = piiMiddleware({ session });
    const result = await middleware.wrapGenerate({
      doGenerate: async () => ({
        content: [
          { type: "text", text: "Mailing [NAME_1]" },
          { type: "tool-call", toolCallId: "c2", toolName: "send", input: '{"to":"[EMAIL_1]"}' },
        ],
      }),
    });
    expect(result.content[0].text).toBe("Mailing Alice Smith");
    expect(JSON.parse(result.content[1].input)).toEqual({ to: "alice@acme.com" });
  });

  it("restores a stream, holding split placeholders back", async () => {
    const { session } = newSession();
    await session.redactTexts(["Alice Smith alice@acme.com"]);
    const middleware = piiMiddleware({ session });
    const parts = [
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Hi [NA" },
      { type: "text-delta", id: "t", delta: "ME_1]!" },
      { type: "text-delta", id: "t", delta: " Bye [NAME" },
      { type: "text-end", id: "t" },
      { type: "tool-input-start", id: "c", toolName: "send" },
      { type: "tool-input-delta", id: "c", delta: '{"to":"[EMAI' },
      { type: "tool-input-delta", id: "c", delta: 'L_1]"}' },
      { type: "tool-input-end", id: "c" },
      { type: "tool-call", toolCallId: "c", toolName: "send", input: '{"to":"[EMAIL_1]"}' },
      { type: "finish" },
    ];
    const { stream } = await middleware.wrapStream({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            parts.forEach((part) => controller.enqueue(part));
            controller.close();
          },
        }),
      }),
    });

    const out: any[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out.push(value);
    }
    const text = out.filter((part) => part.type === "text-delta").map((part) => part.delta);
    expect(text.join("")).toBe("Hi Alice Smith! Bye [NAME");
    expect(text.some((piece) => piece.includes("[NA") && !piece.includes("[NAME"))).toBe(false);
    const toolInput = out
      .filter((part) => part.type === "tool-input-delta")
      .map((part) => part.delta)
      .join("");
    expect(JSON.parse(toolInput)).toEqual({ to: "alice@acme.com" });
    expect(JSON.parse(out.find((part) => part.type === "tool-call").input)).toEqual({
      to: "alice@acme.com",
    });
    expect(out.findIndex((part) => part.type === "text-end")).toBeGreaterThan(
      out.findLastIndex((part) => part.type === "text-delta"),
    );
  });
});
