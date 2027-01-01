/** @see specs/monitors/guardrails-drawer.feature */
import { describe, expect, it } from "vitest";

import {
  type GuardrailLanguage,
  guardrailSnippetOf,
  guardrailVariablesOf,
  readsStoredResults,
} from "../guardrail-snippets.ts";

const LANGUAGES: GuardrailLanguage[] = ["python-async", "python", "typescript", "go", "bash"];

const field = (identifier: string, optional?: boolean) => ({
  identifier,
  type: "str",
  ...(optional ? { optional } : {}),
});

const snippet = (language: GuardrailLanguage, variables: string[], hasThread = false) =>
  guardrailSnippetOf({
    language,
    slug: "evaluators/refund-policy",
    name: "Refund policy",
    variables,
    hasThread,
    endpoint: "https://langwatch.test",
  });

describe("guardrailVariablesOf", () => {
  describe("given an evaluator that declares required and optional fields", () => {
    it("asks for the required ones", () => {
      expect(
        guardrailVariablesOf({ config: null, fields: [field("reply"), field("note", true)] }),
      ).toEqual({ variables: ["reply"], hasThread: false });
    });
  });

  describe("given a judge whose prompt names variables", () => {
    it("asks for each of them once", () => {
      const config = { settings: { prompt: "Is {{output}} right for {{order}}? {{output}}" } };

      expect(guardrailVariablesOf({ config, fields: [field("input", true)] })).toEqual({
        variables: ["output", "order"],
        hasThread: false,
      });
    });

    /** @scenario "The snippets send the newest message beside the thread" */
    it("sends the thread and the newest message instead of the conversation", () => {
      const config = { settings: { prompt: "Judge {{conversation}}" } };

      expect(guardrailVariablesOf({ config, fields: [] })).toEqual({
        variables: ["input"],
        hasThread: true,
      });
    });

    /** @scenario "The snippets send the newest message beside the thread" */
    it("adds no input when the prompt already names the newest message", () => {
      const config = { settings: { prompt: "Is {{output}} right after {{conversation}}?" } };

      expect(guardrailVariablesOf({ config }).variables).toEqual(["output"]);
    });

    /** @scenario "Without the blocking rule the snippets send the conversation itself" */
    it("sends the conversation and no thread where the route reads none", () => {
      const config = { settings: { prompt: "Judge {{conversation}} for {{tone}}" } };

      expect(guardrailVariablesOf({ config }, { sendsTurns: true })).toEqual({
        variables: ["conversation", "tone"],
        hasThread: false,
      });
      expect(
        guardrailVariablesOf(
          { config: null, fields: [field("conversation")] },
          { sendsTurns: true },
        ),
      ).toEqual({ variables: ["conversation"], hasThread: false });
      expect(guardrailVariablesOf({ config: null }, { sendsTurns: true }).variables).toEqual([
        "input",
      ]);
    });

    it("sends only the thread to an evaluator that takes the conversation as a field", () => {
      expect(guardrailVariablesOf({ config: null, fields: [field("conversation")] })).toEqual({
        variables: [],
        hasThread: true,
      });
    });
  });

  describe("given a judge written as messages", () => {
    const asked = (messages: { role: string; content: string }[]) =>
      guardrailVariablesOf({ config: { settings: { messages, prompt: "Is {{input}} rude?" } } });

    /** @scenario "The snippets read a judge that is written as messages" */
    it("asks for what the messages name, not the prompt", () => {
      expect(asked([{ role: "user", content: "Judge {{output}} against {{order}}" }])).toEqual({
        variables: ["output", "order"],
        hasThread: false,
      });
    });

    /** @scenario "The snippets read a judge that is written as messages" */
    it("sends the thread when a message names the conversation", () => {
      expect(
        asked([
          { role: "system", content: "You judge {{tone}}" },
          { role: "user", content: "{{conversation}}" },
        ]),
      ).toEqual({ variables: ["input", "tone"], hasThread: true });
    });

    it("reads the prompt when every message is blank", () => {
      expect(asked([{ role: "user", content: " " }]).variables).toEqual(["input"]);
    });
  });

  describe("given an evaluator that names nothing", () => {
    it("asks for the input", () => {
      expect(guardrailVariablesOf({ config: null })).toEqual({
        variables: ["input"],
        hasThread: false,
      });
    });
  });
});

describe("readsStoredResults", () => {
  it.each([
    ["langwatch/query", true],
    ["langwatch/topic_clustering", true],
    ["langevals/llm_boolean", false],
  ])("answers for %s", (evaluatorType, expected) => {
    expect(readsStoredResults({ config: { evaluatorType } })).toBe(expected);
  });
});

describe("guardrailSnippetOf", () => {
  it.each(LANGUAGES)("sends every variable in %s", (language) => {
    const code = snippet(language, ["input", "order"]);

    expect(code).toContain("evaluators/refund-policy");
    expect(code).toMatch(/"?input"?: /);
    expect(code).toMatch(/"?order"?: /);
    expect(code).not.toMatch(/thread/i);
  });

  it.each(LANGUAGES)("sends the thread's id in %s", (language) => {
    expect(snippet(language, [], true)).toMatch(/thread_id=|threadId,|"thread_id":/);
  });

  /** @scenario "Without the blocking rule the snippets send the conversation itself" */
  it("sends the conversation as a list of turns", () => {
    const turn = '{"input": "user message", "output": "agent reply"}';
    const { data } = JSON.parse(
      /<<EOF\n([\s\S]*?)\nEOF/.exec(snippet("bash", ["conversation"]))![1]!,
    );

    expect(data).toEqual({
      conversation: [{ input: "user message", output: "agent reply" }],
    });
    expect(snippet("go", ["conversation"])).toContain(`llmStep([]map[string]string{${turn}})`);
    expect(snippet("typescript", ["conversation"])).toContain(
      "llmStep(conversation: { input?: string; output?: string }[])",
    );
    expect(snippet("python", ["conversation"])).toContain("def llm_step(conversation: list):");
    expect(snippet("python", ["conversation"])).toContain(`oldest first: [${turn}]`);
  });

  /** @scenario "Variables get names each language accepts" */
  it("gives every variable a name of its own that the language accepts", () => {
    const variables = ["input", "message", "class", "order.id", "order_id", "2nd"];

    const typescript = snippet("typescript", variables);
    expect(typescript).toContain(
      "llmStep(message: string, message_2: unknown, class_2: unknown, order_id: unknown, order_id_2: unknown, value_2nd: unknown)",
    );
    expect(typescript).toContain("class: class_2");
    expect(typescript).toContain('"2nd": value_2nd');
    expect(snippet("python", variables)).toContain(
      "def llm_step(user_input: str, message, class_2,",
    );
    expect(snippet("python", ["__debug__"])).toContain("def llm_step(__debug___2):");
    expect(snippet("go", ["body", "type"])).toContain("llmStep(body_2 any, type_2 any)");
  });

  /** @scenario "The Go and curl examples treat an error status as an error, not a failed guardrail" */
  it("checks the HTTP status in Go before it reads passed", () => {
    const code = snippet("go", ["input"]);
    const statusCheck = code.indexOf("if resp.StatusCode < 200 || resp.StatusCode > 299 {");

    expect(statusCheck).toBeGreaterThan(-1);
    expect(statusCheck).toBeLessThan(code.indexOf("Decode(&guardrail)"));
    expect(code).toContain('return "", fmt.Errorf(');
  });

  /** @scenario "The Go and curl examples treat an error status as an error, not a failed guardrail" */
  it("makes curl fail on an error status and still print the answer", () => {
    expect(snippet("bash", ["input"])).toContain("curl --fail-with-body -X POST");
  });
});
