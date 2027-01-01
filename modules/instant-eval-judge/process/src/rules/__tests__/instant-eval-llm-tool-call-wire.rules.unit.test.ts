/**
 * The judge's own tool call on each LLM wire: the body sent and the call read back.
 * @see modules/instant-eval-judge/specs/instant-eval-scenario-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  instantEvalLlmJudgeBodyOf,
  instantEvalLlmJudgePromptOf,
  readInstantEvalLlmJudgeAnswer,
} from "../instant-eval-llm-judge-wire.rules.ts";
import {
  instantEvalLlmToolCallBodyOf,
  readInstantEvalLlmToolCall,
} from "../instant-eval-llm-tool-call-wire.rules.ts";

const FINISH = {
  name: "finish_test",
  description: "Complete the test with a final verdict",
  parameters: { type: "object", properties: { criteria: { type: "object" } } },
};
const CONTINUE = { name: "continue_test", description: "Continue", parameters: { type: "object" } };
const VERDICT = { name: "make_verdict", description: "Judge now", parameters: { type: "object" } };

describe("instantEvalLlmToolCallBodyOf", () => {
  /** @scenario "The shared verdict call carries the backend's reasoning effort" */
  it("names a set effort on OpenAI Responses, before store, and on no other wire", () => {
    const prompt = { system: "judge", user: "transcript", tools: [FINISH] };
    const openAi = instantEvalLlmToolCallBodyOf({
      wire: "openai_responses",
      model: "llm-model-b",
      prompt,
      reasoningEffort: "medium",
    });
    const others = (["anthropic_messages", "gemini_generate_content"] as const).map((wire) =>
      instantEvalLlmToolCallBodyOf({ wire, model: "m", prompt, reasoningEffort: "medium" }),
    );

    expect(openAi.reasoning).toEqual({ effort: "medium" });
    expect(Object.keys(openAi)).toEqual([
      "model",
      "input",
      "max_output_tokens",
      "reasoning",
      "store",
      "tools",
      "tool_choice",
    ]);
    expect(JSON.stringify(others)).not.toContain("medium");
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("forces the named tool on Anthropic Messages, with the judge's own messages", () => {
    const body = instantEvalLlmToolCallBodyOf({
      wire: "anthropic_messages",
      model: "llm-model-a",
      prompt: { system: "judge", user: "transcript", tools: [FINISH], forcedTool: "finish_test" },
    });

    expect(body).toEqual({
      model: "llm-model-a",
      max_tokens: 8000,
      system: "judge",
      messages: [{ role: "user", content: "transcript" }],
      tools: [
        { name: "finish_test", description: FINISH.description, input_schema: FINISH.parameters },
      ],
      tool_choice: { type: "tool", name: "finish_test" },
    });
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("forces the named function on OpenAI Responses and stores nothing", () => {
    const body = instantEvalLlmToolCallBodyOf({
      wire: "openai_responses",
      model: "llm-model-b",
      prompt: { system: "judge", user: "transcript", tools: [FINISH], forcedTool: "finish_test" },
    });

    expect(body).toEqual({
      model: "llm-model-b",
      input: [
        { role: "developer", content: "judge" },
        { role: "user", content: "transcript" },
      ],
      max_output_tokens: 8000,
      store: false,
      tools: [{ type: "function", ...FINISH, strict: false }],
      tool_choice: { type: "function", name: "finish_test" },
    });
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("requires one of the offered tools when none is forced", () => {
    const prompt = { system: "judge", user: "transcript", tools: [CONTINUE, VERDICT] };

    const anthropic = instantEvalLlmToolCallBodyOf({
      wire: "anthropic_messages",
      model: "m",
      prompt,
    });
    const openAi = instantEvalLlmToolCallBodyOf({ wire: "openai_responses", model: "m", prompt });

    expect(anthropic.tool_choice).toEqual({ type: "any" });
    expect(openAi.tool_choice).toBe("required");
  });
});

describe("the prompt cache of an LLM call", () => {
  const prompt = { system: "judge", user: "transcript", tools: [CONTINUE, VERDICT] };
  const cacheOf = (model: string, wire: "openai_responses" | "anthropic_messages") =>
    instantEvalLlmToolCallBodyOf({ wire, model, prompt }).prompt_cache_options;

  /** @scenario "An LLM call pays for no cache write" */
  it.each(["azure/gpt-6-luna", "openai/gpt-6-luna", "gpt-6-luna", "azure/gpt-5.6-luna"])(
    "is explicit for %s, which charges for cache writes",
    (model) => {
      expect(cacheOf(model, "openai_responses")).toEqual({ mode: "explicit" });
    },
  );

  /** @scenario "An LLM call pays for no cache write" */
  it.each(["mistral/mistral-5-flash", "openai/gpt-5-mini", "gpt-5-mini", "llm-model-b"])(
    "is not set for %s",
    (model) => {
      expect(cacheOf(model, "openai_responses")).toBeUndefined();
    },
  );

  /** @scenario "An LLM call pays for no cache write" */
  it("is never set on Anthropic Messages or for an Anthropic model", () => {
    expect(cacheOf("azure/gpt-6-luna", "anthropic_messages")).toBeUndefined();
    expect(cacheOf("anthropic/claude-opus-5.5", "openai_responses")).toBeUndefined();
  });
});

describe("readInstantEvalLlmToolCall", () => {
  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("reads the called tool, its arguments and the billed tokens on each wire", () => {
    const anthropic = readInstantEvalLlmToolCall({
      wire: "anthropic_messages",
      tools: ["finish_test"],
      body: {
        content: [
          { type: "text", text: "thinking" },
          { type: "tool_use", name: "finish_test", input: { criteria: { a: "true" } } },
        ],
        usage: { input_tokens: 900, output_tokens: 40 },
      },
    });
    const openAi = readInstantEvalLlmToolCall({
      wire: "openai_responses",
      tools: ["continue_test", "make_verdict"],
      body: {
        output: [
          { type: "reasoning" },
          { type: "function_call", name: "make_verdict", arguments: "{}" },
        ],
        usage: { input_tokens: 700, output_tokens: 30 },
      },
    });

    expect(anthropic).toEqual({
      outcome: "called",
      tool: "finish_test",
      input: { criteria: { a: "true" } },
      inputTokens: 900,
      outputTokens: 40,
    });
    expect(openAi).toEqual({
      outcome: "called",
      tool: "make_verdict",
      input: {},
      inputTokens: 700,
      outputTokens: 30,
    });
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("reads no call from a tool that was not offered, and still bills the tokens", () => {
    const reading = readInstantEvalLlmToolCall({
      wire: "openai_responses",
      tools: ["finish_test"],
      body: {
        output: [{ type: "function_call", name: "expand_trace", arguments: "{}" }],
        usage: { input_tokens: 700, output_tokens: 30 },
      },
    });

    expect(reading).toEqual({ outcome: "none", inputTokens: 700, outputTokens: 30 });
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("reads no call from arguments that are not JSON or a body of another shape", () => {
    const badArguments = readInstantEvalLlmToolCall({
      wire: "openai_responses",
      tools: ["finish_test"],
      body: {
        output: [{ type: "function_call", name: "finish_test", arguments: "{not json" }],
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    });
    const otherShape = readInstantEvalLlmToolCall({
      wire: "anthropic_messages",
      tools: ["finish_test"],
      body: { error: "overloaded" },
    });

    expect(badArguments).toEqual({ outcome: "none", inputTokens: 5, outputTokens: 1 });
    expect(otherShape).toEqual({ outcome: "none", inputTokens: 0, outputTokens: 0 });
  });

  /** @scenario "The judge's own call is sent on the leg's wire with its tool forced" */
  it("reads a call sent with empty arguments as a call with no arguments, on both readers", () => {
    const body = {
      output: [{ type: "function_call", name: "evaluation", arguments: "" }],
      usage: { input_tokens: 9, output_tokens: 2 },
    };
    const toolCall = readInstantEvalLlmToolCall({
      wire: "openai_responses",
      tools: ["evaluation"],
      body,
    });
    const judge = readInstantEvalLlmJudgeAnswer({
      wire: "openai_responses",
      body,
      question: { id: "q", kind: "boolean", instructions: "Is it polite?" },
    });

    expect(toolCall).toEqual({
      outcome: "called",
      tool: "evaluation",
      input: {},
      inputTokens: 9,
      outputTokens: 2,
    });
    // No `result` in an empty call: the question has no value, and the tokens are still billed.
    expect(judge).toEqual({ outcome: "none", inputTokens: 9, outputTokens: 2 });
  });
});

describe("instantEvalLlmJudgeBodyOf", () => {
  /** @scenario "The LLM legs send one forced yes-or-no tool call and read it back" */
  it("is the tool-call body with the evaluation tool forced, on every wire", () => {
    const prompt = instantEvalLlmJudgePromptOf({
      job: "search",
      question: { id: "q", kind: "boolean", instructions: "Is it polite?" },
      text: "hello",
    });
    for (const wire of [
      "anthropic_messages",
      "openai_responses",
      "gemini_generate_content",
    ] as const) {
      const judge = instantEvalLlmJudgeBodyOf({ wire, model: "m", prompt, reasoningEffort: "low" });
      const toolCall = instantEvalLlmToolCallBodyOf({
        wire,
        model: "m",
        reasoningEffort: "low",
        prompt: {
          system: prompt.system,
          user: prompt.user,
          tools: [prompt.tool],
          forcedTool: "evaluation",
        },
      });

      expect(judge).toEqual(toolCall);
    }
  });
});

describe("readInstantEvalLlmToolCall, given a paid answer it cannot read", () => {
  /** @scenario "An LLM answer of the wrong shape is still billed for the tokens it reports" */
  it.each([
    ["openai_responses", { output: null, usage: { input_tokens: 5000, output_tokens: 900 } }],
    ["anthropic_messages", { content: "oops", usage: { input_tokens: 5000, output_tokens: 900 } }],
    [
      "gemini_generate_content",
      { candidates: "oops", usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 900 } },
    ],
  ] as const)("reads no call on %s and keeps the reported tokens", (wire, body) => {
    expect(readInstantEvalLlmToolCall({ wire, tools: ["finish_test"], body })).toEqual({
      outcome: "none",
      inputTokens: 5000,
      outputTokens: 900,
    });
  });

  /** @scenario "Upstream numbers outside their range are read as not reported" */
  it.each([
    ["openai_responses", { output: [], usage: { input_tokens: -5000, output_tokens: 10.5 } }],
    ["anthropic_messages", { content: [], usage: { input_tokens: -5000, output_tokens: 10.5 } }],
    [
      "gemini_generate_content",
      { usageMetadata: { promptTokenCount: -5000, candidatesTokenCount: 10.5 } },
    ],
  ] as const)("reads a negative or fractional token count on %s as not reported", (wire, body) => {
    expect(readInstantEvalLlmToolCall({ wire, tools: ["finish_test"], body })).toEqual({
      outcome: "none",
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});
