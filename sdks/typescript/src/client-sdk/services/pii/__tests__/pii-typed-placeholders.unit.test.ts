/**
 * Typed placeholders and mapping ids: a person who types `[ADDRESS_1]` never
 * gets another person's address restored into a tool call, and a session
 * never restores with another conversation's mapping.
 */
import { describe, expect, it } from "vitest";

import { piiMiddleware } from "../ai-sdk";
import { wrapOpenAI } from "../openai";
import { restore, restoreJsonText, restoreText, StreamRestorer } from "../restore";
import { PiiMappingMismatchError, PiiSession } from "../session";
import { PiiEndpointDouble } from "./pii-endpoint-double";

const MAPPING = { "[NAME_1]": "Alice Smith", "[ADDRESS_1]": "12 Main Street" };
const THIS_CONVERSATION = "pii_map_thisconversation000001";
const ANOTHER_CONVERSATION = "pii_map_anotherconversation0001";

const completion = (message: Record<string, unknown>) => ({
  id: "c1",
  choices: [{ index: 0, finish_reason: "stop", message }],
});

const fakeOpenAI = (answers: unknown[]) => {
  const calls: any[] = [];
  return {
    calls,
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

describe("restore of escaped placeholders", () => {
  it("gives back the typed text, never the value", () => {
    expect(restoreText("Ship to [ADDRESS_1_LITERAL]", MAPPING)).toBe("Ship to [ADDRESS_1]");
  });

  it("still restores issued placeholders beside it", () => {
    expect(restoreText("[NAME_1] asked about [NAME_1_LITERAL]", MAPPING)).toBe(
      "Alice Smith asked about [NAME_1]",
    );
  });

  it("takes off one _LITERAL level only", () => {
    expect(restoreText("[NAME_1_LITERAL_LITERAL]", MAPPING)).toBe("[NAME_1_LITERAL]");
  });

  it("gives JSON arguments the typed text", () => {
    expect(JSON.parse(restoreJsonText('{"to":"[ADDRESS_1_LITERAL]"}', MAPPING))).toEqual({
      to: "[ADDRESS_1]",
    });
  });

  it("walks into structures", () => {
    expect(restore({ args: ["[NAME_1_LITERAL]", "[NAME_1]"] }, MAPPING)).toEqual({
      args: ["[NAME_1]", "Alice Smith"],
    });
  });

  it("never restores an escaped placeholder split across stream chunks", () => {
    const restorer = new StreamRestorer(MAPPING);
    const out = restorer.push("to [NAME_1_LIT") + restorer.push("ERAL] now") + restorer.flush();
    expect(out).toBe("to [NAME_1] now");
  });

  it("ignores keys inherited from the object prototype", () => {
    expect(restoreText("[CONSTRUCTOR_1]", {})).toBe("[CONSTRUCTOR_1]");
  });
});

describe("PiiSession mapping id", () => {
  it("keeps the issued mapping id and sends it back", async () => {
    const endpoint = new PiiEndpointDouble();
    const session = new PiiSession({ service: endpoint.service });

    const first = await session.redact({ texts: ["Alice Smith wrote"] });
    await session.redact({ texts: ["Bob Jones replied"] });

    expect(first.mappingId).toMatch(/^pii_map_/);
    expect(session.mappingId).toBe(first.mappingId);
    expect(endpoint.requests[0]?.mappingId).toBeUndefined();
    expect(endpoint.requests[1]?.mappingId).toBe(first.mappingId);
  });

  /** @scenario "Restoring with the mapping of another conversation is refused" */
  it("refuses an answer for another conversation's mapping and keeps its own", async () => {
    const endpoint = new PiiEndpointDouble();
    const session = new PiiSession({ service: endpoint.service });
    await session.redact({ texts: ["Alice Smith wrote"] });
    const before = session.mapping;

    endpoint.answerMappingId = ANOTHER_CONVERSATION;
    await expect(session.redact({ texts: ["Bob Jones replied"] })).rejects.toBeInstanceOf(
      PiiMappingMismatchError,
    );
    expect(session.mapping).toEqual(before);
  });

  it("refuses to restore text redacted under another mapping id", () => {
    const session = new PiiSession({
      service: new PiiEndpointDouble().service,
      mapping: MAPPING,
      mappingId: THIS_CONVERSATION,
    });

    expect(() => session.restore("[NAME_1]", { mappingId: ANOTHER_CONVERSATION })).toThrow(
      PiiMappingMismatchError,
    );
    expect(() => session.streamRestorer({ mappingId: ANOTHER_CONVERSATION })).toThrow(
      PiiMappingMismatchError,
    );
    expect(session.restore("[NAME_1]", { mappingId: THIS_CONVERSATION })).toBe("Alice Smith");
  });
});

describe("wrapOpenAI with a typed placeholder", () => {
  /** @scenario "A tool call that copies the typed placeholder never gets the real value" */
  it("runs the tool with the typed text, not the other person's address", async () => {
    const endpoint = new PiiEndpointDouble();
    const session = new PiiSession({ service: endpoint.service });
    const openai = fakeOpenAI([
      completion({ role: "assistant", content: "Who should get it?" }),
      completion({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "ship",
              arguments: '{"to":"[ADDRESS_1_LITERAL]","for":"[NAME_1]"}',
            },
          },
        ],
      }),
    ]);
    const client = wrapOpenAI(openai, { session });

    const messages: any[] = [
      { role: "user", content: "I am Alice Smith, I live at 12 Main Street" },
    ];
    const first: any = await client.chat.completions.create({ model: "m", messages });
    messages.push(first.choices[0].message);
    messages.push({ role: "user", content: "Ship it to [ADDRESS_1] please" });
    const second: any = await client.chat.completions.create({ model: "m", messages });

    expect(openai.calls[1].messages.at(-1).content).toBe("Ship it to [ADDRESS_1_LITERAL] please");
    const args = JSON.parse(second.choices[0].message.tool_calls[0].function.arguments);
    expect(args).toEqual({ to: "[ADDRESS_1]", for: "Alice Smith" });
  });

  it("refuses to send when the platform answers another conversation's mapping id", async () => {
    const endpoint = new PiiEndpointDouble();
    endpoint.answerMappingId = ANOTHER_CONVERSATION;
    const session = new PiiSession({
      service: endpoint.service,
      mapping: MAPPING,
      mappingId: THIS_CONVERSATION,
    });
    const openai = fakeOpenAI([completion({ role: "assistant", content: "[NAME_1]" })]);
    const client = wrapOpenAI(openai, { session });

    await expect(
      client.chat.completions.create({
        model: "m",
        messages: [{ role: "user", content: "Hi, Bob Jones here" }],
      }),
    ).rejects.toBeInstanceOf(PiiMappingMismatchError);
    expect(openai.calls).toEqual([]);
  });
});

describe("piiMiddleware with a typed placeholder", () => {
  it("gives the tool call input the typed text", async () => {
    const session = new PiiSession({ service: new PiiEndpointDouble().service, mapping: MAPPING });
    const middleware = piiMiddleware({ session });

    const params: any = await middleware.transformParams({
      params: {
        prompt: [{ role: "user", content: [{ type: "text", text: "Ship to [ADDRESS_1]" }] }],
      },
    });
    const result: any = await middleware.wrapGenerate({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "ship",
            input: '{"to":"[ADDRESS_1_LITERAL]"}',
          },
        ],
      }),
    });

    expect(params.prompt[0].content[0].text).toBe("Ship to [ADDRESS_1_LITERAL]");
    expect(JSON.parse(result.content[0].input)).toEqual({ to: "[ADDRESS_1]" });
  });
});
