/**
 * The Messages route a cached judge call takes for Claude on Anthropic or Bedrock (ADR-249).
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleForParameters, speaksAnthropicMessages } from "../execution-handle.rules.ts";

const ANTHROPIC_ANSWER = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4-5",
  content: [{ type: "text", text: "ok" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: {
    input_tokens: 12,
    output_tokens: 3,
    cache_creation_input_tokens: 2_048,
    cache_read_input_tokens: 0,
  },
};

describe("speaksAnthropicMessages", () => {
  /** @scenario "Only Claude on Anthropic or Bedrock takes the Messages route" */
  it("names Claude on Anthropic or Bedrock, and nothing else", () => {
    expect(speaksAnthropicMessages("anthropic/claude-sonnet-4-5")).toBe(true);
    expect(speaksAnthropicMessages("bedrock/eu.anthropic.claude-sonnet-4-5-v1:0")).toBe(true);
    expect(speaksAnthropicMessages("bedrock/amazon.nova-pro-v1:0")).toBe(false);
    expect(speaksAnthropicMessages("vertex_ai/claude-sonnet-4-5")).toBe(false);
    expect(speaksAnthropicMessages("openai/gpt-5-mini")).toBe(false);
  });
});

describe("handleForParameters on the Messages route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** @scenario "Only Claude on Anthropic or Bedrock takes the Messages route" */
  it("posts an Anthropic body to nlpgo's messages route with the credential headers and reads the cache write", async () => {
    const sent: { url: string; headers: Headers; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body as string) });
      return new Response(JSON.stringify(ANTHROPIC_ANSWER), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const model = handleForParameters({
      providerKey: "anthropic",
      model: "anthropic/claude-sonnet-4-5",
      parameters: { api_key: "sk-ant-test", model: "anthropic/claude-sonnet-4-5" },
      executionProxyBaseUrl: "http://nlp.test/go/proxy/v1",
      dialect: "anthropic_messages",
    });

    const answer = await model.doGenerate({
      prompt: [
        { role: "system", content: "Judge it." },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "shared",
              providerOptions: { anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } } },
            },
            { type: "text", text: "per trace" },
          ],
        },
      ],
    });

    const [call] = sent;
    expect(call?.url).toBe("http://nlp.test/go/proxy/v1/messages");
    expect(call?.headers.get("x-litellm-api_key")).toBe("sk-ant-test");
    expect(call?.body).toMatchObject({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "shared", cache_control: { type: "ephemeral", ttl: "1h" } },
            { type: "text", text: "per trace" },
          ],
        },
      ],
    });
    expect(answer.usage.inputTokens.cacheWrite).toBe(2_048);
  });
});
