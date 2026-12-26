/**
 * What a structured answer puts on the wire, and when it is asked again as JSON (ADR-236).
 * The real AI SDK handle talks to a local server standing in for nlpgo's proxy.
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-structured-generation.feature
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { allowConsole, createTestLogger } from "@langwatch/test-harness";
import { APICallError, NoObjectGeneratedError } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { handleForParameters } from "../../rules/execution-handle.rules.ts";
import { ModelProviderStructuredGenerationService } from "../model-provider-structured-generation.service.ts";

type Reply = { status: number; body: unknown };
type SentBody = Record<string, unknown> & { messages: { role: string; content: string }[] };

const LLAMA = "bedrock/eu.meta.llama3-2-3b-instruct-v1:0";
const ANSWER = { name: "Refund request" };
const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

const completion = (message: Record<string, unknown>, finish: string): Reply => ({
  status: 200,
  body: {
    id: "chatcmpl_1",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", ...message } }],
    usage: USAGE,
  },
});
const byTool = completion(
  {
    content: null,
    tool_calls: [
      {
        id: "call_1",
        type: "function",
        function: { name: "answer", arguments: JSON.stringify({ answer: ANSWER }) },
      },
    ],
  },
  "tool_calls",
);
const WRITTEN = JSON.stringify({ answer: ANSWER });
const byJson = completion({ content: WRITTEN }, "stop");
const refusal = (message: string, status = 400): Reply => ({
  status,
  body: { error: { message, type: "invalid_request_error" } },
});

let server: Server | undefined;

/** A proxy that answers each request with `reply`, and the bodies it was sent. */
async function harness({ model, reply }: { model: string; reply: (body: SentBody) => Reply }) {
  const sent: SentBody[] = [];
  const listening = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as SentBody;
      sent.push(body);
      const answer = reply(body);
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer.body));
    });
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
  const { port } = listening.address() as AddressInfo;
  const handle = handleForParameters({
    providerKey: model.split("/")[0]!,
    model,
    parameters: { api_key: "test" },
    executionProxyBaseUrl: `http://127.0.0.1:${port}/go/proxy/v1`,
  });
  const { logger, lines } = createTestLogger();
  const service = ModelProviderStructuredGenerationService.create({
    execution: {
      resolveWithModel: async () => ({ handle, model, dialect: "chat", projectRates: [] }),
    },
    logger,
  });
  const generate = () =>
    service.generate({
      projectId: "project_1",
      featureKey: "scenarios.generator",
      schema: z.object({ name: z.string() }),
      system: "You generate scenarios.",
      prompt: "A refund request",
      maxRetries: 0,
      timeoutMs: 5_000,
    });
  return { generate, sent, lines };
}

afterEach(async () => {
  const listening = server;
  server = undefined;
  if (listening) await new Promise((resolve) => listening.close(resolve));
});

describe("structured generation on the wire", () => {
  describe("when the provider takes a JSON response format", () => {
    /** @scenario "OpenAI, Gemini and the other providers are asked for JSON" */
    it.each([
      "openai/gpt-6-luna",
      "gemini/gemini-3.5-flash-lite",
      "azure/gpt-5-mini",
      "custom/in-house",
    ])("asks %s for a JSON object, with no tool", async (model) => {
      // The SDK warns that this handle sends the JSON format without its schema.
      allowConsole();
      const { generate, sent } = await harness({
        model,
        reply: () => completion({ content: JSON.stringify(ANSWER) }, "stop"),
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toEqual([
        {
          model,
          messages: [
            { role: "system", content: "You generate scenarios." },
            { role: "user", content: "A refund request" },
          ],
          response_format: { type: "json_object" },
        },
      ]);
    });
  });

  describe("when a provider asked for JSON writes text around it", () => {
    /** @scenario "A provider asked for JSON may answer with text around it" */
    it.each([
      ["prose", `Here it is: ${JSON.stringify(ANSWER)} Anything else?`],
      ["a code fence", `\`\`\`json\n${JSON.stringify(ANSWER)}\n\`\`\``],
    ])("reads JSON wrapped in %s from one call", async (_wrapper, content) => {
      allowConsole();
      const { generate, sent } = await harness({
        model: "openrouter/anthropic/claude-haiku-5.5",
        reply: () => completion({ content }, "stop"),
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(1);
    });
  });

  describe("when a reply is cut short while the model is thinking", () => {
    /** @scenario "An object in reasoning cut short is not the answer" */
    it("throws for an answer that fits the schema, as it is only a thought", async () => {
      allowConsole();
      const { generate } = await harness({
        model: "openrouter/anthropic/claude-haiku-5.5",
        reply: () =>
          completion({ content: `<think>Maybe ${JSON.stringify(ANSWER)} but` }, "length"),
      });

      const failure = await generate().catch((error: unknown) => error);

      expect(NoObjectGeneratedError.isInstance(failure)).toBe(true);
    });
  });

  describe("when the answer does not fit the schema", () => {
    /** @scenario "An answer outside the schema fails by the way it was asked for" */
    it.each([
      ["prose", "Sure! A refund."],
      ["another object", JSON.stringify({ title: "Refund request" })],
    ])(
      "throws the SDK's NoObjectGeneratedError for %s in the JSON format",
      async (_kind, content) => {
        allowConsole();
        const { generate, sent } = await harness({
          model: "openai/gpt-6-luna",
          reply: () => completion({ content }, "stop"),
        });

        const failure = await generate().catch((error: unknown) => error);

        expect(NoObjectGeneratedError.isInstance(failure)).toBe(true);
        expect(failure).toMatchObject({ name: "AI_NoObjectGeneratedError" });
        expect(sent).toHaveLength(1);
      },
    );

    /** @scenario "An answer outside the schema fails by the way it was asked for" */
    it.each(["anthropic/claude-haiku-5-5", "bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0"])(
      "throws a Zod error for the answer tool on %s",
      async (model) => {
        const misfit = {
          id: "call_1",
          type: "function",
          function: { name: "answer", arguments: JSON.stringify({ answer: { title: "Refund" } }) },
        };
        const { generate } = await harness({
          model,
          reply: () => completion({ content: null, tool_calls: [misfit] }, "tool_calls"),
        });

        await expect(generate()).rejects.toBeInstanceOf(z.ZodError);
      },
    );
  });

  describe("when the model takes a forced tool call", () => {
    /** @scenario "The answer comes back through a forced tool call" */
    it("forces the answer tool and sends no response format", async () => {
      const { generate, sent } = await harness({ model: LLAMA, reply: () => byTool });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(1);
      expect(sent[0]?.tool_choice).toEqual({ type: "function", function: { name: "answer" } });
      expect(sent[0]?.tools).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty("response_format");
    });

    /** @scenario "Claude is never sent a JSON response format" */
    it.each(["anthropic/claude-haiku-5-5", "bedrock/eu.anthropic.claude-haiku-4-5-20251001-v1:0"])(
      "answers for %s, which refuses a response format",
      async (model) => {
        const { generate, sent } = await harness({
          model,
          reply: (body) =>
            "response_format" in body ? refusal("refusing to drop 'response_format'") : byTool,
        });

        await expect(generate()).resolves.toEqual(ANSWER);

        expect(sent).toHaveLength(1);
      },
    );
  });

  describe("when the model refuses a forced tool", () => {
    /** @scenario "A Claude model that refuses a forced tool is asked to call it instead" */
    it.each(["anthropic/claude-opus-5-5", "bedrock/eu.anthropic.claude-sonnet-5-5"])(
      "asks %s for the tool in the system turn",
      async (model) => {
        const { generate, sent, lines } = await harness({ model, reply: () => byTool });

        await expect(generate()).resolves.toEqual(ANSWER);

        expect(sent).toHaveLength(1);
        expect(sent[0]?.tool_choice).toBe("auto");
        const system = sent[0]?.messages.find((message) => message.role === "system")?.content;
        expect(system).toContain("You generate scenarios.");
        expect(system).toContain("Answer only by calling the answer tool");
        expect(lines).toHaveLength(0);
      },
    );

    it("asks for JSON when it answers in prose anyway", async () => {
      const { generate, sent } = await harness({
        model: "anthropic/claude-opus-5-5",
        reply: (body) =>
          "tools" in body ? completion({ content: "Sure! A refund." }, "stop") : byJson,
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(2);
    });
  });

  describe("when the provider refuses tools", () => {
    /** @scenario "A model that refuses the tool is asked once more for JSON" */
    it.each([
      ["Llama", "This model doesn't support the toolConfig.toolChoice.tool field.", 400],
      ["Claude", 'tool_choice: type "tool" and "any" are not supported for this model.', 400],
    ])("asks for JSON after %s's refusal", async (_server, message, status) => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: (body) => ("tools" in body ? refusal(message, status) : byJson),
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(2);
      expect(sent[1]).not.toHaveProperty("tools");
      expect(sent[1]).not.toHaveProperty("tool_choice");
      expect(sent[1]).not.toHaveProperty("response_format");
      const system = sent[1]?.messages.find((message) => message.role === "system")?.content;
      expect(system).toContain("You generate scenarios.");
      expect(system).toContain('"required":["name"]');
    });

    /** @scenario "The JSON is read out of the text around it" */
    it.each([
      ["reasoning", `<think>Maybe {"name": "x"}?</think>\n${WRITTEN}`],
      ["prose", `Here it is: ${WRITTEN} Anything else?`],
      ["a code fence", `\`\`\`json\n${WRITTEN}\n\`\`\``],
      ["two reasoning ends", `<think>I write </think> last</think>${WRITTEN}`],
    ])("reads JSON wrapped in %s", async (_wrapper, content) => {
      const { generate } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body
            ? refusal("this model does not support tools")
            : completion({ content }, "stop"),
      });

      await expect(generate()).resolves.toEqual(ANSWER);
    });

    it.each([
      ["on its own", "", ""],
      ["after reasoning", "<think>Hm.</think>", ""],
      ["in prose", "Here it is: ", " Anything else?"],
      ["in a code fence", "```json\n", "\n```"],
    ])("keeps a reasoning marker inside a value, %s", async (_place, before, after) => {
      const answer = { name: "literal </think>" };
      const { generate } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body
            ? refusal("this model does not support tools")
            : completion({ content: `${before}${JSON.stringify({ answer })}${after}` }, "stop"),
      });

      await expect(generate()).resolves.toEqual(answer);
    });

    it.each([
      ["whole", `<think>${WRITTEN}</think>Sorry, I can't.`],
      [
        "with a marker in a value",
        '<think>{"answer":{"name":"literal </think>"}}</think>Sorry, I cannot answer.',
      ],
      ["after a marker in the words", `<think>I write </think> then ${WRITTEN}</think>Sorry.`],
      ["and never finished", '<think>{"answer":{"name":"literal </think>"}} or so'],
    ])("never takes an object the model only thought about, %s", async (_place, content) => {
      const { generate } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body
            ? refusal("this model does not support tools")
            : completion({ content }, "stop"),
      });

      await expect(generate()).rejects.toThrow("Invalid input");
    });

    /** @scenario "A refusal is logged without what the model was sent" */
    it("logs the refusal's status and none of the prompt", async () => {
      const { generate, lines } = await harness({
        model: LLAMA,
        reply: (body) => ("tools" in body ? refusal("this model does not support tools") : byJson),
      });

      await generate();

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        errorName: "AI_APICallError",
        statusCode: 400,
        projectId: "project_1",
        featureKey: "scenarios.generator",
        model: LLAMA,
      });
      const logged = JSON.stringify(lines);
      expect(logged).not.toContain("A refund request");
      expect(logged).not.toContain("You generate scenarios.");
    });

    it("reads the refusal from an error body the SDK has no shape for", async () => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body
            ? { status: 400, body: { detail: "this model does not support tools" } }
            : byJson,
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(2);
    });

    /** @scenario "The JSON attempt happens once" */
    it("stops after one JSON attempt", async () => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body
            ? refusal("this model does not support tools")
            : refusal("overloaded", 503),
      });

      await expect(generate()).rejects.toThrow("overloaded");

      expect(sent).toHaveLength(2);
    });
  });

  describe("when the server ignores the tool and answers in prose", () => {
    /** @scenario "A model that answers in prose instead of calling the tool is asked once more for JSON" */
    it("asks for JSON, without tools", async () => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: (body) =>
          "tools" in body ? completion({ content: "Sure! A refund." }, "stop") : byJson,
      });

      await expect(generate()).resolves.toEqual(ANSWER);

      expect(sent).toHaveLength(2);
      expect(sent[1]).not.toHaveProperty("tools");
      expect(sent[1]).not.toHaveProperty("response_format");
    });

    it("stops after one JSON attempt when that is prose too", async () => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: () => completion({ content: "Sure! A refund." }, "stop"),
      });

      await expect(generate()).rejects.toThrow("Invalid input");

      expect(sent).toHaveLength(2);
    });

    /** @scenario "A reply cut short is not asked again as JSON" */
    it.each(["length", "content_filter"])("keeps the failure for a %s finish", async (finish) => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: () => completion({ content: "Sure! A ref" }, finish),
      });

      await expect(generate()).rejects.toThrow("Invalid input");

      expect(sent).toHaveLength(1);
    });
  });

  describe("when the provider refuses the call for another reason", () => {
    /** @scenario "Any other failure is not asked again as JSON" */
    it.each([
      ["a bad key", "Incorrect API key provided", 401],
      [
        "a long prompt",
        "This model's maximum context length is 8192 tokens. However, you requested 9000 tokens (8900 in the messages, 100 in the functions). Please reduce the length.",
        400,
      ],
      ["an outage", "The server had an error while processing your request", 500],
      ["an unsupported parameter", "Unsupported parameter: 'temperature' is not supported", 400],
    ])("keeps the failure for %s", async (_reason, message, status) => {
      const { generate, sent } = await harness({
        model: LLAMA,
        reply: () => refusal(message, status),
      });

      const failure = await generate().catch((error: unknown) => error);

      expect(APICallError.isInstance(failure)).toBe(true);
      expect(sent).toHaveLength(1);
    });
  });
});
