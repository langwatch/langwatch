import { describe, expect, it } from "vitest";

import {
  ClaudeCodeCanonicaliserService,
  isConversationalQuerySource,
} from "../claude-code/claudeCodeCanonicaliser.ts";
import { ClaudeCodeRequestService } from "../claude-code/claudeCodeRequest.ts";
import { ClaudeCodeResponseService } from "../claude-code/claudeCodeResponse.ts";
import { createExtractorContext, createLogExtractorContext } from "./testHelpers.ts";

const claudeCodeResponseService = ClaudeCodeResponseService.create();

const claudeCodeRequestService = ClaudeCodeRequestService.create();

const SCOPE = "com.anthropic.claude_code.events";

describe("ClaudeCodeCanonicaliserService.applyLog", () => {
  // The model-call events (api_request / api_request_body / api_response_body)
  // are folded downstream from the log path itself, not lifted onto canonical
  // attributes here. The only claude_code event this extractor lifts is
  // user_prompt.

  /** @scenario "A Claude Code turn is filed under its session by its prompt record" */
  it("lifts the user-typed prompt onto langwatch.input from a user_prompt event", () => {
    // claude-code 2.x only emits the `prompt` attribute when
    // OTEL_LOG_USER_PROMPTS=1 is in the env. The langwatch wrapper
    // sets that by default for claude, so this is the standard path.
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "user_prompt",
      prompt: "Reply EXACTLY this token and nothing else: PONG-X",
      "session.id": "sess_user_prompt",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({
      "langwatch.input": "Reply EXACTLY this token and nothing else: PONG-X",
      "gen_ai.conversation.id": "sess_user_prompt",
      "langwatch.thread.id": "sess_user_prompt",
    });
    expect(ctx.recordRule).toHaveBeenCalledWith("claude-code/user_prompt");
  });

  /** @scenario "A Claude Code turn is filed under its session by its prompt record" */
  it("files the trace under no conversation when the record names no session", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "user_prompt",
      prompt: "hi",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out["gen_ai.conversation.id"]).toBeUndefined();
    expect(ctx.out["langwatch.thread.id"]).toBeUndefined();
  });

  it("does NOT overwrite a thread.id already set by an earlier event", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "user_prompt",
      prompt: "hi",
      "session.id": "sess_new",
    });
    ctx.out["langwatch.thread.id"] = "sess_earlier";

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out["langwatch.thread.id"]).toBe("sess_earlier");
    expect(ctx.out["langwatch.input"]).toBe("hi");
  });

  /** @scenario a launcher's declared session groups every harness session it runs */
  it("threads the record on a launcher's declared session over the run's session id", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "user_prompt",
      prompt: "hi",
      "session.id": "sess_run",
      "langwatch.session.id": "agent_scout",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out["langwatch.thread.id"]).toBe("agent_scout");
  });

  /** @scenario A user prompt's declared input replaces the wrapped prompt */
  it("keeps a launcher's declared input over the wrapped prompt", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "user_prompt",
      prompt: "## Context\nmemory\n[#support] Ada · message msg_1\nCan you check the build?",
      "langwatch.input": "Can you check the build?",
      "session.id": "sess_wrapped",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out["langwatch.input"]).toBe("Can you check the build?");
  });

  it("returns no-op for a non-claude_code scope", () => {
    const ctx = createLogExtractorContext("com.openai.codex.events", {
      "event.name": "user_prompt",
      prompt: "ignored",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });

  it("does NOT lift the model-call events on the log path", () => {
    // api_request is folded downstream; this extractor must NOT re-lift
    // cost/tokens onto the fold (that would double-count). It ignores it.
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_request",
      model: "claude-opus-4-7",
      cost_usd: "0.0875",
      input_tokens: "120",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });

  it("returns no-op for an unknown event in claude_code scope", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "tool_decision",
      tool_name: "Bash",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });
});

describe("ClaudeCodeCanonicaliserService.apply (span side)", () => {
  it("lifts the CLI's bare-named token + model attrs onto canonical gen_ai.usage.* on the native llm_request span", () => {
    const ctx = createExtractorContext(
      {
        model: "claude-opus-4-7",
        input_tokens: 120,
        output_tokens: 45,
        cache_read_tokens: 900,
        cache_creation_tokens: 30,
      },
      { name: "claude_code.llm_request" },
    );

    ClaudeCodeCanonicaliserService.create().apply(ctx);

    expect(ctx.out).toEqual({
      "gen_ai.request.model": "claude-opus-4-7",
      "gen_ai.usage.input_tokens": 120,
      "gen_ai.usage.output_tokens": 45,
      "gen_ai.usage.cache_read.input_tokens": 900,
      "gen_ai.usage.cache_creation.input_tokens": 30,
    });
    expect(ctx.recordRule).toHaveBeenCalledWith("claude-code/llm_request");
  });

  it("lifts no model attributes from a span that isn't claude_code.llm_request", () => {
    // Gateway-proxied traffic and the tool call's phases must not be touched
    // here: token and model lifting exists ONLY for the native model-call span.
    const ctx = createExtractorContext(
      { model: "claude-opus-4-7", input_tokens: 120 },
      { name: "claude_code.tool.execution" },
    );

    ClaudeCodeCanonicaliserService.create().apply(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });

  describe("given a claude_code.tool span that carries no span type", () => {
    /** @scenario "A Claude Code tool span is typed as a tool" */
    it("types it as a tool and lifts nothing else", () => {
      const ctx = createExtractorContext(
        { tool_name: "Bash", model: "claude-opus-4-7", input_tokens: 120 },
        { name: "claude_code.tool" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out).toEqual({ "langwatch.span.type": "tool" });
      expect(ctx.recordRule).toHaveBeenCalledWith("claude-code/tool");
    });

    /** @scenario "A Claude Code tool span is typed as a tool" */
    it("leaves its execution and blocked-on-user children to their own type", () => {
      for (const name of ["claude_code.tool.execution", "claude_code.tool.blocked_on_user"]) {
        const ctx = createExtractorContext({ tool_name: "Bash" }, { name });

        ClaudeCodeCanonicaliserService.create().apply(ctx);

        expect(ctx.out).toEqual({});
      }
    });
  });

  it("never overwrites a canonical attribute a gateway-proxied gen_ai.* span already set", () => {
    // setAttrIfAbsent semantics: if GenAICanonicaliserService (or an earlier rule) already
    // claimed the canonical key, this extractor must not clobber it.
    const ctx = createExtractorContext({ input_tokens: 999 }, { name: "claude_code.llm_request" });
    ctx.out["gen_ai.usage.input_tokens"] = 10;

    ClaudeCodeCanonicaliserService.create().apply(ctx);

    expect(ctx.out["gen_ai.usage.input_tokens"]).toBe(10);
  });

  it("does not fire for a zero-valued token count", () => {
    const ctx = createExtractorContext(
      { input_tokens: 0, output_tokens: 0 },
      { name: "claude_code.llm_request" },
    );

    ClaudeCodeCanonicaliserService.create().apply(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });
});

describe("isConversationalQuerySource", () => {
  it("treats repl_main_thread + an absent source as conversational", () => {
    expect(isConversationalQuerySource("repl_main_thread")).toBe(true);
    expect(isConversationalQuerySource(null)).toBe(true);
  });

  it("treats utility sources as non-conversational", () => {
    expect(isConversationalQuerySource("generate_session_title")).toBe(false);
    expect(isConversationalQuerySource("prompt_suggestion")).toBe(false);
  });
});

describe("extractAssistantTextFromResponseBody (exported helper)", () => {
  it("lifts concatenated assistant text from content[]", () => {
    const body = JSON.stringify({
      model: "claude-opus-4-7",
      content: [
        {
          type: "text",
          text: "0 files (directory exists but is empty).\n\nUNLOCK-KNOBS-TEST-PROOF-7777",
        },
      ],
    });
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(body)).toBe(
      "0 files (directory exists but is empty).\n\nUNLOCK-KNOBS-TEST-PROOF-7777",
    );
  });

  it("ignores tool_use + thinking blocks, only lifts text blocks", () => {
    const body = JSON.stringify({
      content: [
        { type: "thinking", thinking: "<REDACTED>", signature: "Ev4DCmM..." },
        { type: "text", text: "Let me run that." },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "ls" },
        },
      ],
    });
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(body)).toBe(
      "Let me run that.",
    );
  });

  it("joins multiple text blocks with a blank line", () => {
    const body = JSON.stringify({
      content: [
        { type: "text", text: "First paragraph." },
        { type: "text", text: "Second paragraph." },
      ],
    });
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(body)).toBe(
      "First paragraph.\n\nSecond paragraph.",
    );
  });

  it("returns null for non-string / empty / malformed / non-array content", () => {
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(void 0)).toBeNull();
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(null)).toBeNull();
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(42)).toBeNull();
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody("")).toBeNull();
    expect(
      claudeCodeResponseService.extractAssistantTextFromResponseBody("{not valid json"),
    ).toBeNull();
    expect(
      claudeCodeResponseService.extractAssistantTextFromResponseBody(JSON.stringify({})),
    ).toBeNull();
    expect(
      claudeCodeResponseService.extractAssistantTextFromResponseBody(
        JSON.stringify({ content: "string-not-array" }),
      ),
    ).toBeNull();
    expect(
      claudeCodeResponseService.extractAssistantTextFromResponseBody(
        JSON.stringify({
          content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }],
        }),
      ),
    ).toBeNull();
  });
});

describe("buildInputMessagesFromRequestBody (exported helper)", () => {
  it("parses system + every turn into a role/content conversation", () => {
    const body = JSON.stringify({
      model: "claude-opus-4-8",
      system: "You are a coding assistant.",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: [{ type: "text", text: "Hello" }] },
      ],
    });
    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(body)).toEqual([
      { role: "system", content: "You are a coding assistant." },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello" },
    ]);
  });

  it("flattens text + tool_result + tool_use blocks; drops thinking/images", () => {
    const body = JSON.stringify({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "look at this" },
            {
              type: "tool_result",
              content: [{ type: "text", text: "result" }],
            },
            { type: "tool_use", name: "Read", input: { path: "x" } },
            { type: "thinking", thinking: "<redacted>" },
            { type: "image", source: {} },
          ],
        },
      ],
    });
    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(body)).toEqual([
      { role: "user", content: "look at this\n\nresult\n\n[tool_use: Read]" },
    ]);
  });

  it("flattens a system array of content blocks", () => {
    const body = JSON.stringify({
      system: [
        { type: "text", text: "line one" },
        { type: "text", text: "line two" },
      ],
      messages: [{ role: "user", content: "go" }],
    });
    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(body)).toEqual([
      { role: "system", content: "line one\n\nline two" },
      { role: "user", content: "go" },
    ]);
  });

  it("returns null for truncated / malformed / message-less bodies", () => {
    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(void 0)).toBeNull();
    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody("")).toBeNull();
    // claude truncates large request bodies inline -> invalid JSON tail.
    expect(
      claudeCodeRequestService.buildInputMessagesFromRequestBody(
        '{"model":"x","messages":[{"role":"u',
      ),
    ).toBeNull();
    expect(
      claudeCodeRequestService.buildInputMessagesFromRequestBody(JSON.stringify({})),
    ).toBeNull();
    // messages present but every turn flattens to empty -> null.
    expect(
      claudeCodeRequestService.buildInputMessagesFromRequestBody(
        JSON.stringify({ messages: [{ role: "user", content: [] }] }),
      ),
    ).toBeNull();
  });
});

describe("buildInputMessagesFromRequestBody tool-result turns", () => {
  const toolResultTurn = {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "toolu_1", content: "(dispatched #1)" },
      {
        type: "tool_result",
        tool_use_id: "toolu_2",
        content: [{ type: "text", text: "404 https://acme.example.com/old" }],
      },
    ],
  };

  /** @scenario "A user turn holding only tool results reads as the tools answering" */
  it("reads a user turn of only tool results as a tool message with their text", () => {
    const body = JSON.stringify({
      messages: [
        { role: "user", content: "Check the ACME links" },
        { role: "assistant", content: [{ type: "tool_use", name: "REPL", input: {} }] },
        toolResultTurn,
      ],
    });

    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(body)).toEqual([
      { role: "user", content: "Check the ACME links" },
      { role: "assistant", content: "[tool_use: REPL]" },
      { role: "tool", content: "(dispatched #1)\n\n404 https://acme.example.com/old" },
    ]);
  });

  /** @scenario "A user turn holding only tool results reads as the tools answering" */
  it("keeps a turn that mixes typed text with tool results as the user's", () => {
    const body = JSON.stringify({
      messages: [
        {
          role: "user",
          content: [...toolResultTurn.content, { type: "text", text: "now fix it" }],
        },
      ],
    });

    expect(claudeCodeRequestService.buildInputMessagesFromRequestBody(body)?.[0]?.role).toBe(
      "user",
    );
  });

  /** @scenario "A user turn holding only tool results reads as the tools answering" */
  it("reads a truncated body's tool-result turns the same way", () => {
    const full = JSON.stringify({
      messages: [
        { role: "user", content: "Check the ACME links" },
        toolResultTurn,
        { role: "user", content: "x".repeat(200) },
      ],
    });
    const cut = full.slice(0, full.length - 120);

    const roles = claudeCodeRequestService
      .buildInputMessagesFromRequestBody(cut)
      ?.map((message) => message.role);
    expect(roles?.slice(0, 2)).toEqual(["user", "tool"]);
  });
});

describe("deriveClaudeRequestBody turns mixing typed text with tool results", () => {
  const mixedTurn = {
    role: "user",
    content: [
      { type: "text", text: "before the results" },
      { type: "tool_result", tool_use_id: "toolu_1", content: "balance 4471" },
      { type: "text", text: "now fix it" },
    ],
  };
  const heldTurn = {
    role: "tool",
    content: "before the results\n\nbalance 4471\n\nnow fix it",
    mixed: {
      role: "user",
      parts: [
        { role: "user", content: "before the results" },
        { role: "tool", content: "balance 4471" },
        { role: "user", content: "now fix it" },
      ],
    },
  };

  /** @scenario "Tool results in a mixed user turn are hidden and the typed text is not" */
  it("reads the turn as the tools' and says beside it which text is whose", () => {
    const body = JSON.stringify({ messages: [mixedTurn] });

    expect(claudeCodeRequestService.deriveClaudeRequestBody(body).messages).toEqual([heldTurn]);
  });

  /** @scenario "Tool results in a mixed user turn are hidden and the typed text is not" */
  it("reads a truncated body's mixed turn the same way", () => {
    const full = JSON.stringify({
      messages: [mixedTurn, { role: "user", content: "x".repeat(200) }],
    });
    const { messages } = claudeCodeRequestService.deriveClaudeRequestBody(
      full.slice(0, full.length - 120),
    );

    expect(messages?.[0]).toEqual(heldTurn);
  });
});

describe("extractAssistantOutputFromResponseBody", () => {
  it("renders a tool_use reply as the output so a tool-deciding call is not empty", () => {
    const body = JSON.stringify({
      content: [
        { type: "text", text: "Let me check." },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Bash",
          input: { command: "ls /tmp" },
        },
      ],
    });
    const out = claudeCodeResponseService.extractAssistantOutputFromResponseBody(body) ?? "";
    expect(out).toContain("Let me check.");
    expect(out).toContain("[tool_use: Bash]");
    expect(out).toContain("ls /tmp");
  });

  it("matches the text-only extractor for a plain text reply", () => {
    const body = JSON.stringify({
      content: [{ type: "text", text: "PONG-Z" }],
    });
    expect(claudeCodeResponseService.extractAssistantOutputFromResponseBody(body)).toBe("PONG-Z");
    expect(claudeCodeResponseService.extractAssistantTextFromResponseBody(body)).toBe("PONG-Z");
  });

  it("returns null for an empty or unparseable body", () => {
    expect(claudeCodeResponseService.extractAssistantOutputFromResponseBody("")).toBeNull();
    expect(
      claudeCodeResponseService.extractAssistantOutputFromResponseBody("{not json"),
    ).toBeNull();
    expect(claudeCodeResponseService.extractAssistantOutputFromResponseBody(null)).toBeNull();
  });
});

describe("extractSessionTitleFromResponseBody", () => {
  const titleBody = (text: string): string => JSON.stringify({ content: [{ type: "text", text }] });

  describe("given the title generator's own reply", () => {
    /** @scenario The title lifts from a generate_session_title response body, capped */
    it("reads the title out of the JSON text block", () => {
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(
          titleBody('{"title": "Fix the flaky session fold test"}'),
        ),
      ).toBe("Fix the flaky session fold test");
    });

    /** @scenario The title lifts from a generate_session_title response body, capped */
    it("caps a title long enough to be something other than a title", () => {
      const title = claudeCodeResponseService.extractSessionTitleFromResponseBody(
        titleBody(JSON.stringify({ title: "b".repeat(4_000) })),
      );
      expect(title).toHaveLength(512);
    });
  });

  describe("given a body that is not a title", () => {
    /** @scenario An unparseable title body sets no title */
    it("answers null for every deviation instead of guessing", () => {
      // Unparseable body, and the truncation claude applies past its inline cap.
      expect(claudeCodeResponseService.extractSessionTitleFromResponseBody("{not json")).toBeNull();
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(
          '{"content":[{"type":"text","text":"{\\"title\\": \\"Fix the fl',
        ),
      ).toBeNull();
      // Parseable body whose text is prose, not the title JSON.
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(titleBody("Done, pushed.")),
      ).toBeNull();
      // Right shape, wrong type or empty.
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(titleBody('{"title": 7}')),
      ).toBeNull();
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(
          titleBody('{"title": "   "}'),
        ),
      ).toBeNull();
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(titleBody('["a title"]')),
      ).toBeNull();
      // No text block at all.
      expect(
        claudeCodeResponseService.extractSessionTitleFromResponseBody(
          JSON.stringify({ content: [{ type: "tool_use", name: "Bash" }] }),
        ),
      ).toBeNull();
      expect(claudeCodeResponseService.extractSessionTitleFromResponseBody("")).toBeNull();
    });
  });
});

describe("ClaudeCodeCanonicaliserService.applyLog api_request reasoning effort", () => {
  /** @scenario "Claude Code reasoning effort is lifted from the model call log event" */
  it("lifts the effort setting onto the canonical reasoning-effort key for a conversational turn", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_request",
      query_source: "repl_main_thread",
      effort: "high",
      model: "claude-opus-5",
      cost_usd: "0.02",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({ "gen_ai.request.reasoning_effort": "high" });
    expect(ctx.recordRule).toHaveBeenCalledWith("claude-code/api_request");
  });

  it("lifts effort for sdk-driven turns (claude -p sessions)", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_request",
      query_source: "sdk",
      effort: "low",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out["gen_ai.request.reasoning_effort"]).toBe("low");
  });

  it("does NOT lift effort from a utility call, whose setting is not the session's", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_request",
      query_source: "generate_session_title",
      effort: "low",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({});
    expect(ctx.recordRule).not.toHaveBeenCalled();
  });

  it("stays a no-op when the api_request carries no effort attribute", () => {
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_request",
      query_source: "repl_main_thread",
      cost_usd: "0.01",
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({});
  });
});

describe("ClaudeCodeCanonicaliserService.applyLog api_response_body cache TTL split", () => {
  /** @scenario "Claude Code cache TTL split is lifted from the response body log event" */
  it("lifts the per-TTL cache creation counts from the response body usage", () => {
    const body = JSON.stringify({
      content: [{ type: "text", text: "ok" }],
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 36610,
        cache_creation: {
          ephemeral_5m_input_tokens: 1200,
          ephemeral_1h_input_tokens: 35410,
        },
      },
    });
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_response_body",
      body,
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({
      "gen_ai.usage.cache_creation_5m.input_tokens": 1200,
      "gen_ai.usage.cache_creation_1h.input_tokens": 35410,
    });
  });

  it("lifts only the non-zero side of the split", () => {
    const body = JSON.stringify({
      usage: {
        cache_creation: {
          ephemeral_5m_input_tokens: 0,
          ephemeral_1h_input_tokens: 36610,
        },
      },
    });
    const ctx = createLogExtractorContext(SCOPE, {
      "event.name": "api_response_body",
      body,
    });

    ClaudeCodeCanonicaliserService.create().applyLog(ctx);

    expect(ctx.out).toEqual({
      "gen_ai.usage.cache_creation_1h.input_tokens": 36610,
    });
  });

  it("stays a no-op when the usage has no TTL split or the body is unparseable", () => {
    for (const body of [
      JSON.stringify({ usage: { cache_creation_input_tokens: 100 } }),
      "{not json",
      "",
    ]) {
      const ctx = createLogExtractorContext(SCOPE, {
        "event.name": "api_response_body",
        body,
      });
      ClaudeCodeCanonicaliserService.create().applyLog(ctx);
      expect(ctx.out).toEqual({});
    }
  });
});

describe("isConversationalQuerySource sdk turns", () => {
  it("treats sdk-driven turns as conversational so -p sessions keep their reply", () => {
    expect(isConversationalQuerySource("sdk")).toBe(true);
    expect(isConversationalQuerySource("repl_main_thread")).toBe(true);
    expect(isConversationalQuerySource(null)).toBe(true);
    expect(isConversationalQuerySource("generate_session_title")).toBe(false);
    expect(isConversationalQuerySource("prompt_suggestion")).toBe(false);
  });
});

describe("buildInputMessagesFromRequestBody tool definitions", () => {
  /** @scenario "Tool definitions are surfaced from the request body" */
  it("surfaces the tools array as a compact system-side message", () => {
    const body = JSON.stringify({
      system: "You are a coding assistant.",
      tools: [
        { name: "Bash", description: "Run shell commands.\nLong details." },
        { name: "mcp__grafana__query_loki", description: "Query Loki logs." },
      ],
      messages: [{ role: "user", content: "go" }],
    });
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(body)!;
    expect(out[0]).toEqual({
      role: "system",
      content: "You are a coding assistant.",
    });
    expect(out[1]!.role).toBe("system");
    expect(out[1]!.content).toContain("[tools available: 2]");
    expect(out[1]!.content).toContain("Bash: Run shell commands.");
    expect(out[1]!.content).toContain("mcp__grafana__query_loki");
    expect(out[1]!.content).not.toContain("Long details");
    expect(out[2]).toEqual({ role: "user", content: "go" });
  });
});

describe("salvageTruncatedRequestBody (claude's 60KB inline cap)", () => {
  /** @scenario "A truncated request body still yields its leading messages" */
  it("recovers every complete leading message when the cut lands mid-history", () => {
    const intact = JSON.stringify({
      model: "claude-opus-5",
      messages: [
        { role: "user", content: "first turn" },
        { role: "assistant", content: "first reply" },
        { role: "user", content: "second turn with a long tail" },
      ],
    });
    // Cut inside the THIRD message's content string, the way claude cuts.
    const cut =
      intact.slice(0, intact.indexOf("long tail")) +
      "long ta\n\n[TRUNCATED - Content exceeds 60KB limit]";
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(cut)!;
    expect(out[0]).toEqual({ role: "user", content: "first turn" });
    expect(out[1]).toEqual({ role: "assistant", content: "first reply" });
    const note = out[out.length - 1]!;
    expect(note.role).toBe("system");
    expect(note.content).toContain("truncated");
  });

  /** @scenario "A truncated request body still yields the system prompt when the cut lands inside it" */
  it("recovers the partial system prompt when the cut lands inside it", () => {
    const raw =
      '{"model":"claude-opus-5","messages":[{"role":"user","content":"hi"}],' +
      '"system":[{"type":"text","text":"You are Claude Code, working in the acme repo. Follow CLAU';
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(raw)!;
    const system = out.find(
      (m) => m.role === "system" && m.content.includes("You are Claude Code"),
    )!;
    expect(system.content).toContain("working in the acme repo");
    expect(system.content).toContain("[system prompt truncated");
    expect(out.some((m) => m.content === "hi")).toBe(true);
  });

  /** @scenario "A cut through an emoji leaves no half character in the recovered text" */
  it.each([
    ["between the two escapes", "\\ud83d"],
    ["inside the second escape", "\\ud83d\\ude0"],
    ["between the raw halves", "\ud83d"],
  ])("drops the half emoji when the cut lands %s", (_where, half) => {
    const raw = `{"messages":[{"role":"user","content":"q"}],"system":"Kept 😀 then ${half}`;
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(raw)!;
    const system = out.find((m) => m.role === "system")!;
    expect(system.content.split("\n\n")[0]).toBe("Kept 😀 then ");
  });

  /** @scenario "A cut through an emoji leaves no half character in the recovered text" */
  it("keeps a whole emoji the cut landed right after", () => {
    const raw = '{"messages":[{"role":"user","content":"q"}],"system":"Kept \\ud83d\\ude00';
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(raw)!;
    const system = out.find((m) => m.role === "system")!;
    expect(system.content.split("\n\n")[0]).toBe("Kept 😀");
  });

  it("recovers a partial STRING system value cut mid-escape", () => {
    const raw = '{"messages":[{"role":"user","content":"q"}],"system":"Line one\\nLine two\\';
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(raw)!;
    const system = out.find((m) => m.role === "system")!;
    expect(system.content).toContain("Line one\nLine two");
    expect(system.content).toContain("[system prompt truncated");
  });

  it("recovers complete tool definitions before the cut", () => {
    const raw =
      '{"messages":[{"role":"user","content":"q"}],' +
      '"tools":[{"name":"Bash","description":"Run commands"},{"name":"Cut","descrip';
    const out = claudeCodeRequestService.buildInputMessagesFromRequestBody(raw)!;
    const tools = out.find((m) => m.content.includes("[tools available"))!;
    expect(tools.content).toContain("Bash: Run commands");
    expect(tools.content).not.toContain("Cut");
  });

  it("still returns null when nothing complete precedes the cut", () => {
    expect(
      claudeCodeRequestService.buildInputMessagesFromRequestBody(
        '{"model":"x","messages":[{"role":"u',
      ),
    ).toBeNull();
  });
});

/**
 * Cache billing rate varies by lifetime; stated only in response body (log stream, not span).
 * Span records cache write amount; lifetime detection delegates to logs.
 */
describe("ClaudeCodeCanonicaliserService.apply cache lifetime", () => {
  describe("given a claude code model call that wrote to its cache", () => {
    /** @scenario "A call that does not say how long its cache lives is priced as before" */
    it("records what was written without qualifying how long it lives", () => {
      const ctx = createExtractorContext(
        { model: "claude-opus-5", cache_creation_tokens: 17854 },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation.input_tokens"]).toBe(17854);
      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
    });

    /** @scenario "An hour-long cache write is recorded only where the provider states it" */
    it("keeps a lifetime the emitter put on the span itself", () => {
      const ctx = createExtractorContext(
        {
          model: "claude-opus-5",
          cache_creation_tokens: 17854,
          "gen_ai.usage.cache_creation_1h.input_tokens": 4000,
        },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      // Gateway-emitted spans carry the split already. Canonical output merges
      // over the span rather than replacing it, so writing nothing here is
      // what leaves the emitter's own 4000 standing.
      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
      expect(ctx.bag.attrs.get("gen_ai.usage.cache_creation_1h.input_tokens")).toBe(4000);
    });
  });

  describe("given a claude code model call that wrote nothing to its cache", () => {
    /** @scenario "A call that does not say how long its cache lives is priced as before" */
    it("records no cache lifetime", () => {
      const ctx = createExtractorContext(
        { model: "claude-opus-5", input_tokens: 100 },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
    });
  });

  describe("given a call whose llm_request.context states who made it", () => {
    /** @scenario "A main-thread call's cache writes price as hour-long entries" */
    it("stamps the hour-long count for an interaction-context call", () => {
      const ctx = createExtractorContext(
        {
          model: "claude-opus-5",
          cache_creation_tokens: 17854,
          "llm_request.context": "interaction",
        },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBe(17854);
    });

    /** @scenario "A sub-agent call's cache writes price as five-minute entries" */
    it("asserts no hour-long count for a tool-context call", () => {
      const ctx = createExtractorContext(
        {
          model: "claude-opus-5",
          cache_creation_tokens: 17854,
          "llm_request.context": "tool",
        },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
    });
  });

  describe("given a call with no stated context", () => {
    /** @scenario "A call with no stated context prices its writes conservatively" */
    it("asserts no hour-long count", () => {
      const ctx = createExtractorContext(
        { model: "claude-opus-5", cache_creation_tokens: 17854 },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
    });
  });

  describe("given a span that already carries an hour-long cache count", () => {
    /** @scenario "A provider-stated split is never overwritten" */
    it("keeps the provider's own count", () => {
      const ctx = createExtractorContext(
        {
          model: "claude-opus-5",
          cache_creation_tokens: 17854,
          "llm_request.context": "interaction",
          "gen_ai.usage.cache_creation_1h.input_tokens": 4000,
        },
        { name: "claude_code.llm_request" },
      );

      ClaudeCodeCanonicaliserService.create().apply(ctx);

      expect(ctx.out["gen_ai.usage.cache_creation_1h.input_tokens"]).toBeUndefined();
      expect(ctx.bag.attrs.get("gen_ai.usage.cache_creation_1h.input_tokens")).toBe(4000);
    });
  });
});
