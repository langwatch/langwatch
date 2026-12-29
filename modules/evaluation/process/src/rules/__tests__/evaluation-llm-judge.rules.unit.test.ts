/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type { EvaluatorJudgeEngine } from "@langwatch/evaluator-contract";
import { estimateTokensFromBytes } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  fitContexts,
  LLM_JUDGE_ANSWER_RESERVE_TOKENS,
  llmJudgeTokenBudgetOf,
} from "../evaluation-llm-judge-budget.rules.ts";
import {
  failOnApplied,
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
  llmJudgeVerdictSchemaOf,
} from "../evaluation-llm-judge.rules.ts";

/** A catalogue model whose input window is 128000 tokens. */
const WINDOW_128K_MODEL = "mistralai/mistral-small-3.1-24b-instruct";

const CATEGORIES = [
  { name: "solved", description: "The agent solved the problem" },
  { name: "unsolved", description: "The agent did not solve it" },
];

function askOf(request: ReturnType<typeof llmJudgeRequestOf>) {
  if (request.kind !== "ask") throw new Error(`expected a call, got a skip: ${request.details}`);
  return request;
}

function userTextOf(request: ReturnType<typeof askOf>): string {
  const [turn] = request.messages;
  if (turn?.role !== "user") throw new Error("expected one user turn");
  return turn.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

const judge = (engine: Omit<EvaluatorJudgeEngine, "kind">): EvaluatorJudgeEngine => ({
  kind: "llm_judge",
  ...engine,
});

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a judge whose prompt names {{output}}", () => {
    describe("when it judges a trace with an input and an output", () => {
      /** @scenario The judge reads the prompt as instructions and the mapped trace data as content */
      it("fills {{output}} only in the user turn, and sends the output once", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { model: "openai/gpt-6-luna", prompt: "Return false when {{output}} is rude" },
        });
        const request = askOf(
          llmJudgeRequestOf({
            resultType: "pass_fail",
            settings,
            data: { input: "hi", output: "go away" },
          }),
        );

        expect(userTextOf(request)).toBe(
          "# Input\nhi\n\n# Task\nReturn false when go away is rude",
        );
        expect(request.system).toContain("Return false when the output below is rude");
        expect(request.system).not.toContain("go away");
        expect(request.system).toContain("never invert it");
        expect(request.schema.parse({ reasoning: "r", result: false })).toEqual({
          reasoning: "r",
          result: false,
        });
      });
    });
  });

  describe("given a judge whose prompt names the input, the output and a variable of its own", () => {
    const prompt = "Judge {{ output }} for {{input}} by {{house_rules}}";

    /** @scenario "The system turn holds no unfilled placeholder" */
    it.each(["pass_fail", "score", "category"] as const)(
      "points the %s judge's system turn at the user turn, the same for every trace",
      (resultType) => {
        const settings = llmJudgeSettingsOf({
          resultType,
          settings: { prompt, categories: CATEGORIES },
        });
        const systems = ["go away", "of course"].map(
          (output) =>
            askOf(
              llmJudgeRequestOf({
                resultType,
                settings,
                data: { input: "hi", output, house_rules: "Be kind" },
              }),
            ).system,
        );

        expect(systems[0]).toContain(
          "Judge the output below for the input below by the house rules below",
        );
        expect(systems[0]).toMatch(
          /^You are the judge\. The user's message repeats the instructions/,
        );
        expect(systems[0]).not.toContain("{{");
        expect(systems[1]).toBe(systems[0]);
      },
    );

    /** @scenario "A judge that names no placeholder keeps its system turn" */
    it("repeats a prompt without placeholders word for word", () => {
      const plain = 'Return false when the reply is rude. Read "{ output }" as text.';
      const settings = llmJudgeSettingsOf({ resultType: "pass_fail", settings: { prompt: plain } });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output: "go away" } }),
      );

      expect(request.system.startsWith(`${plain}\n\n`)).toBe(true);
    });
  });

  describe("given a judge written as messages whose system message names the input", () => {
    /** @scenario "A system message reads a content field the run does not carry as empty" */
    it("leaves the name out and sends an output that holds it as it is", () => {
      const output = "Write {{input}} in your template";
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          messages: [
            { role: "system", content: "The question: {{input}}. The answer: {{output}}" },
            { role: "user", content: "Is the answer polite?" },
          ],
        },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );

      expect(request.system).toContain(`The question: . The answer: ${output}`);
    });
  });

  describe("given a prompt that names fields the run has no value for", () => {
    /** @scenario "A missing value is sent empty" */
    it.each([{}, { output: null, expected_output: undefined }])(
      "sends them empty and keeps an undeclared name as typed: %j",
      (missing) => {
        const prompt = "Is [{{output}}] like [{{ expected_output }}]? Ignore {{my_template}}";
        const settings = llmJudgeSettingsOf({ resultType: "pass_fail", settings: { prompt } });
        const data = { input: "hi", ...missing };

        const request = askOf(llmJudgeRequestOf({ resultType: "pass_fail", settings, data }));

        expect(userTextOf(request)).toBe(
          "# Input\nhi\n\n# Task\nIs [] like []? Ignore {{my_template}}",
        );
      },
    );
  });

  describe("given a score judge with the range 1 to 5", () => {
    describe("when it judges a trace", () => {
      /** @scenario A score judge asks in the words langevals asks in */
      it("uses langevals' wording and names the range", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "score",
          settings: { prompt: "Rate the answer", min: 1, max: 5 },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "score", settings, data: { output: "Done!" } }),
        );

        expect(request.system).toBe(
          "Rate the answer. Always output a valid json for the function call\n\nThe score runs from 1 to 5.",
        );
        expect(userTextOf(request)).toBe(
          "# Output\nDone!\n\n# Task\nRate the answer\n\nThe score runs from 1 to 5.",
        );
        const { score, reasoning } = z.toJSONSchema(request.schema).properties as Record<
          string,
          { description?: string }
        >;
        expect(score?.description).toBe("your final score for the task");
        expect(reasoning?.description).toContain("how they combine into the final score");
      });
    });
  });

  describe("given a judge written as messages", () => {
    const MESSAGES = [
      { role: "system", content: "You check that answers are polite." },
      { role: "user", content: "Is this rude? {{output}}" },
      { role: "assistant", content: "I will check it." },
      { role: "user", content: "Answer for {{output}} only." },
    ];

    describe("when it judges a trace with an output", () => {
      /** @scenario "A judge written as messages sends them in order with the variables filled" */
      it("sends the system message with the framing and the turns in order, filled", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { prompt: "ignored", messages: MESSAGES },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output: "go away" } }),
        );

        expect(request.system).toMatch(/^You check that answers are polite\.\n\n/);
        expect(request.system).toContain("never invert it");
        expect(request.messages).toEqual([
          { role: "user", content: [{ type: "text", text: "Is this rude? go away" }] },
          { role: "assistant", content: "I will check it." },
          { role: "user", content: [{ type: "text", text: "Answer for go away only." }] },
        ]);
      });
    });

    describe("when its messages do not name the input", () => {
      /** @scenario "A judge written as messages still sends the content its messages do not name" */
      it("opens the last user turn with the input section", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { messages: [{ role: "user", content: "Is {{output}} rude?" }] },
        });
        const request = askOf(
          llmJudgeRequestOf({
            resultType: "pass_fail",
            settings,
            data: { input: "hi", output: "go away" },
          }),
        );

        expect(request.messages).toEqual([
          { role: "user", content: [{ type: "text", text: "# Input\nhi\n\nIs go away rude?" }] },
        ]);
      });
    });

    describe("when its last message is an assistant message", () => {
      /** @scenario "A judge whose messages end on an assistant message asks for the verdict last" */
      it("asks for the verdict in a user turn after it", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "score",
          settings: {
            messages: [
              { role: "user", content: "Score {{output}}." },
              { role: "assistant", content: "Ready." },
            ],
            min: 1,
            max: 5,
          },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "score", settings, data: { output: "fine" } }),
        );

        expect(request.messages.at(-1)).toEqual({
          role: "user",
          content: [{ type: "text", text: "Give your verdict on the above." }],
        });
        expect(request.system).toBe("The score runs from 1 to 5.");
      });
    });

    describe("when the saved messages have no text or are not a list", () => {
      /** @scenario "Messages with no text read as the prompt" */
      it.each([
        [[{ role: "user", content: "  " }]],
        ["not a list"],
        [[{ role: "tool", content: "x" }]],
      ])("reads the prompt as a judge without messages does (%j)", (messages) => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { prompt: "Return false when {{output}} is rude", messages },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output: "go away" } }),
        );

        expect(settings.messages).toBeUndefined();
        expect(userTextOf(request)).toBe("# Task\nReturn false when go away is rude");
      });
    });
  });

  describe("given a category judge with the categories solved and unsolved", () => {
    describe("when it judges a trace", () => {
      /** @scenario A category judge lists its categories and may only answer one of them */
      it("lists both categories and accepts only those labels", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "category",
          settings: { prompt: "Did the agent solve it?", categories: CATEGORIES },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "category", settings, data: { output: "Done!" } }),
        );

        expect(request.system).toBe(
          "Did the agent solve it?. Always output a valid json for the function call",
        );
        expect(userTextOf(request)).toBe(
          "# Output\nDone!\n\n# Task\nDid the agent solve it?\n\n# Categories\n- solved: The agent solved the problem\n- unsolved: The agent did not solve it",
        );
        expect(request.schema.validate({ reasoning: "r", label: "solved" })).toBe(true);
        expect(request.schema.validate({ reasoning: "r", label: "maybe" })).toBe(false);
      });
    });
  });

  describe("given a category judge with the categories not applicable and Pass", () => {
    const schema = llmJudgeVerdictSchemaOf({
      resultType: "category",
      categories: [
        { name: "not applicable", description: "" },
        { name: "Pass", description: "" },
      ],
    });

    describe("when the judge answers a category in other case, spacing or quotes", () => {
      /** @scenario A category label in other case, spacing or quotes is read as that category */
      it("records the category's own name", () => {
        const labelOf = (label: string) =>
          (schema.parse({ reasoning: "r", label }) as { label: string }).label;

        expect(labelOf("Not  Applicable")).toBe("not applicable");
        expect(labelOf(" pass ")).toBe("Pass");
        expect(labelOf('"Pass"')).toBe("Pass");
        expect(schema.validate({ reasoning: "r", label: "partial" })).toBe(false);
      });
    });

    describe("when two categories fold to the same label", () => {
      it("refuses the answer rather than pick one", () => {
        const twins = llmJudgeVerdictSchemaOf({
          resultType: "category",
          categories: [
            { name: "Pass", description: "" },
            { name: "pass", description: "" },
          ],
        });

        expect(twins.validate({ reasoning: "r", label: "PASS" })).toBe(false);
        expect(twins.validate({ reasoning: "r", label: "pass" })).toBe(true);
      });
    });
  });

  describe("given a trace whose mapped input, output and contexts are all empty", () => {
    /** @scenario A judge with nothing to read is skipped without a call */
    it("skips with No content to evaluate", () => {
      const settings = llmJudgeSettingsOf({ resultType: "pass_fail", settings: {} });

      expect(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { input: "", output: null, contexts: [" "] },
        }),
      ).toEqual({
        kind: "skip",
        details: "No content to evaluate",
        reason: "evaluator_missing_field",
      });
    });
  });

  describe("given a prompt that names a filled variable and no input, output or contexts", () => {
    /** @scenario A judge whose prompt names a filled variable reads it as its content */
    it("asks the model with the variable's text in the task", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Read {{conversation}}. Pass if resolved." },
      });

      const request = askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { input: "", output: "", conversation: "**User:** hi\n**Agent:** done" },
        }),
      );

      expect(JSON.stringify(request.messages)).toContain("**User:** hi");
    });
  });

  describe("given a category judge whose settings list no categories", () => {
    /** @scenario A category judge with no categories is skipped without a call */
    it("skips, and reads the catalogue default only when the setting is unset", () => {
      const fromDefault = llmJudgeSettingsOf({ resultType: "category", settings: {} });
      expect(fromDefault.categories.length).toBeGreaterThan(0);

      const saved = llmJudgeSettingsOf({
        resultType: "category",
        settings: { prompt: "Classify", categories: [] },
      });
      const request = llmJudgeRequestOf({
        resultType: "category",
        settings: saved,
        data: { output: "x" },
      });
      expect(saved.categories).toEqual([]);
      expect(request.kind).toBe("skip");
    });
  });

  describe("given a judge whose max tokens is far below a long output", () => {
    /** @scenario Content over the judge's max tokens is cut keeping both ends */
    it("cuts the output keeping its opening and ending, and notes what was left out", () => {
      const output = `OPENING ${"filler ".repeat(4_000)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Rude?", max_tokens: 1_000 },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );
      const text = userTextOf(request);

      expect(text.length).toBeLessThan(output.length / 4);
      expect(text).toContain("OPENING");
      expect(text).toContain("ENDING");
      expect(request.note).toMatch(/tokens were omitted .* maximum of 1000 tokens/);
    });

    /** @scenario A prompt that leaves no room within the max tokens skips the run */
    it("skips when the prompt alone fills the budget", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "word ".repeat(400), max_tokens: 300 },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings,
        data: { output: "x" },
      });

      expect(request).toMatchObject({ kind: "skip" });
      expect(request).toMatchObject({
        kind: "skip",
        details: expect.stringContaining("leaves no room"),
        reason: "evaluator_input_too_large",
      });
    });

    /** @scenario A prompt variable never takes the room of the content */
    it("keeps half the room for a long output and fills the variables that fit", () => {
      const output = `OPENING ${"filler ".repeat(4_000)}ENDING`;
      const fits = "Kind. ".repeat(200);
      const requestWith = (prompt: string, data: Record<string, unknown>) => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { prompt, max_tokens: 1_000 },
        });
        return askOf(llmJudgeRequestOf({ resultType: "pass_fail", settings, data }));
      };

      const once = requestWith("Is it {{tone}}?", { output, tone: fits });
      const twice = requestWith("Is it {{tone}} or not {{tone}}?", { output, tone: fits });

      expect(userTextOf(once)).toContain(`Is it ${fits}?`);
      expect(userTextOf(once)).toContain("ENDING");
      expect(once.note).toMatch(/^\d+ tokens were omitted/);
      expect(once.note).not.toContain("tone");
      expect(userTextOf(twice)).toMatch(/Is it Kind\. .* or not Kind\. .*Kind\. \?/s);
      expect(userTextOf(twice)).not.toContain("{{tone}}");
      expect(twice.note).toContain(
        "Variables cut in the middle to fit the maximum of 1000 tokens: tone.",
      );
      for (const request of [once, twice]) {
        const sent = `${request.system}${userTextOf(request)}`;
        expect(estimateTokensFromBytes(sent)).toBeLessThanOrEqual(1_000);
      }
    });

    /** @scenario A prompt variable never takes the room of the content */
    it("leaves out a variable when no useful part of it fits every place the prompt names it", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "By {{policy}}? ".repeat(20), max_tokens: 1_000 },
      });

      const request = askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { output: "go away", policy: "filler ".repeat(4_000) },
        }),
      );

      expect(userTextOf(request)).toContain("By {{policy}}?");
      expect(userTextOf(request)).toContain("go away");
      expect(request.note).toBe(
        "Variables left out of the evaluator prompt to fit the maximum of 1000 tokens: policy.",
      );
    });

    /** @scenario A prompt variable a little too large is cut keeping both ends */
    it("keeps the policy's ends and the whole output within the default budget", () => {
      const output = `OPENING ${"filler ".repeat(30_000)}ENDING`;
      const policy = `FIRST RULE ${"rule ".repeat(64_000)}LAST RULE`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Follows {{policy}}?" },
      });

      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output, policy } }),
      );
      const text = userTextOf(request);

      expect(text).toContain(output);
      expect(text).toContain("Follows FIRST RULE");
      expect(text).toContain("LAST RULE?");
      expect(estimateTokensFromBytes(`${request.system}${text}`)).toBeGreaterThan(120_000);
      expect(estimateTokensFromBytes(`${request.system}${text}`)).toBeLessThanOrEqual(128_000);
      expect(request.note).toBe(
        "Variables cut in the middle to fit the maximum of 128000 tokens: policy.",
      );
    });

    /** @scenario A name and the text that fills it are not both counted */
    it("fills a short variable named many times when the filled prompt fits", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Check {{answer}} ".repeat(80), max_tokens: 900 },
      });

      const request = askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { output: "ok", answer: "x" },
        }),
      );

      expect(userTextOf(request)).toContain("Check x ".repeat(80).trim());
      expect(request).not.toHaveProperty("note");
    });

    /** @scenario A prompt variable a little too large is cut keeping both ends */
    it("cuts an oversized variable of a judge written as messages and judges the output", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          messages: [
            { role: "system", content: "Follow {{policy}}." },
            { role: "user", content: "Is {{output}} polite?" },
          ],
          max_tokens: 1_000,
        },
      });

      const request = askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { output: "go away", policy: `FIRST ${"filler ".repeat(4_000)}LAST` },
        }),
      );

      expect(request.system).toContain("Follow FIRST filler");
      expect(request.system).toContain("filler LAST.");
      expect(userTextOf(request)).toBe("Is go away polite?");
      expect(request.note).toBe(
        "Variables cut in the middle to fit the maximum of 1000 tokens: policy.",
      );
    });

    /** @scenario A run with only variables too large to cut is skipped */
    it("skips a run whose only variable has no useful room", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: `${"word ".repeat(80)}{{answer}}`, max_tokens: 300 },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings,
        data: { answer: "filler ".repeat(4_000) },
      });

      expect(request).toMatchObject({ kind: "skip", reason: "evaluator_input_too_large" });
    });

    /** @scenario Max tokens of 0 reads as the default budget */
    it("reads max tokens 0 as the default budget, never a skip", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Rude?", max_tokens: 0 },
      });

      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output: "x" } }),
      );

      expect(request.note).toBeUndefined();
    });
  });

  describe("given a judge on a model whose window is 128k tokens and a trace over it", () => {
    /** @scenario The judge's budget is capped by its model's window less room for the answer */
    it("cuts the content to the window less the answer reserve", () => {
      const output = `OPENING ${"filler ".repeat(100_000)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { model: WINDOW_128K_MODEL, prompt: "Rude?" },
      });

      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );

      expect(llmJudgeTokenBudgetOf({ maxTokens: undefined, model: WINDOW_128K_MODEL })).toBe(
        128_000 - LLM_JUDGE_ANSWER_RESERVE_TOKENS,
      );
      expect(estimateTokensFromBytes(userTextOf(request))).toBeLessThanOrEqual(119_808);
      expect(userTextOf(request)).toContain("ENDING");
      expect(request.note).toMatch(/maximum of 119808 tokens/);
    });
  });

  describe("given a prompt naming {{output}} and a trace whose output is over the budget", () => {
    /** @scenario Content the prompt names is fitted to the budget and sent once */
    it("fills the prompt with the cut output, counted once, and keeps it out of the system turn", () => {
      const output = `OPENING ${"filler ".repeat(4_000)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Return false when {{output}} is rude", max_tokens: 2_000 },
      });

      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );
      const text = userTextOf(request);

      expect(text.startsWith("# Task\nReturn false when OPENING")).toBe(true);
      expect(text.match(/OPENING/g)).toHaveLength(1);
      expect(text).toContain("ENDING is rude");
      expect(estimateTokensFromBytes(text) + estimateTokensFromBytes(request.system)).toBeLessThan(
        2_000,
      );
      expect(request.system).not.toContain("filler");
      expect(request.note).toMatch(/maximum of 2000 tokens/);
    });
  });

  describe("given messages naming {{output}} twice and an output that fits once, not twice", () => {
    /** @scenario "Content the prompt names twice is counted twice" */
    it("cuts each copy so both fit the budget, and notes what was left out", () => {
      const output = `OPENING ${"filler ".repeat(400)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          messages: [
            { role: "user", content: "Is this rude? {{output}}" },
            { role: "user", content: "Answer for {{output}} only." },
          ],
          max_tokens: 1_000,
        },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );
      const sent = JSON.stringify(request.messages) + request.system;

      expect(estimateTokensFromBytes(output)).toBeLessThan(1_000);
      expect(estimateTokensFromBytes(sent)).toBeLessThanOrEqual(1_000);
      expect(sent.match(/OPENING/g)).toHaveLength(2);
      expect(request.note).toMatch(/tokens were omitted .* maximum of 1000 tokens/);
    });
  });

  describe("given messages whose system message takes over a third of the budget", () => {
    /** @scenario "A long system message is counted once" */
    it("sends whole an output that fits in what the system message leaves", () => {
      const output = `OPENING ${"filler ".repeat(200)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          messages: [
            { role: "system", content: `You judge answers. ${"Be fair. ".repeat(350)}` },
            { role: "user", content: "Is this rude? {{output}}" },
          ],
          max_tokens: 2_000,
        },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );

      expect(JSON.stringify(request.messages)).toContain(output);
      expect(request).not.toHaveProperty("note");
    });
  });

  describe("given a system message reading a variable that is not the output", () => {
    /** @scenario "A variable the system message reads is counted in the budget" */
    it.each([
      { words: 300, cutsPolicy: false },
      { words: 400, cutsPolicy: true },
    ])("judges a long output by a policy of $words words", ({ words, cutsPolicy }) => {
      const policy = `POLICY ${"rule ".repeat(words)}LAST RULE`;
      const output = `OPENING ${"filler ".repeat(400)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          messages: [
            { role: "system", content: "Judge by this policy: {{policy}}" },
            { role: "user", content: "Is this allowed? {{output}}" },
          ],
          max_tokens: 1_000,
        },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output, policy } }),
      );
      const sent = JSON.stringify(request.messages) + request.system;

      expect(request.system.includes(policy)).toBe(!cutsPolicy);
      expect(request.system).toContain("Judge by this policy: POLICY rule");
      expect(request.system).toContain("LAST RULE");
      expect(sent).toContain("ENDING");
      expect(estimateTokensFromBytes(sent)).toBeLessThanOrEqual(1_000);
      expect(request.note).toMatch(/tokens were omitted .* maximum of 1000 tokens/);
      expect(request.note?.includes("Variables cut in the middle")).toBe(cutsPolicy);
    });
  });

  describe("given a messages judge with a stable variable and a maximum of 2000 tokens", () => {
    const requestOf = ({
      system,
      user,
      policyWords,
      output,
    }: {
      system: string;
      user: string;
      policyWords: number;
      output: string;
    }) =>
      askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings: llmJudgeSettingsOf({
            resultType: "pass_fail",
            settings: {
              messages: [
                { role: "system", content: system },
                { role: "user", content: `${user} {{policy}} {{output}}` },
              ],
              max_tokens: 2_000,
            },
          }),
          data: { output, policy: `POLICY ${"rule ".repeat(policyWords)}` },
          stableVariables: ["policy"],
        }),
      );

    /** @scenario "A messages judge's stable variable leaves room for every message" */
    it("counts the user message, so the output is sent whole", () => {
      const output = `OPENING ${"filler ".repeat(170)}ENDING`;
      const request = requestOf({
        system: "You judge answers.",
        user: "Weigh each point. ".repeat(220),
        policyWords: 2_000,
        output,
      });

      expect(JSON.stringify(request.messages)).toContain(output);
      expect(request.stableText).toContain("POLICY");
      expect(request).not.toHaveProperty("note");
    });

    /** @scenario "A messages judge's stable variable leaves room for every message" */
    it("counts a long system message once, so a stable variable that fits is kept", () => {
      const request = requestOf({
        system: `You judge answers. ${"Be fair. ".repeat(350)}`,
        user: "Is this allowed?",
        policyWords: 220,
        output: "Yes.",
      });

      expect(request.stableText).toContain(`POLICY ${"rule ".repeat(220)}`.trim());
    });
  });

  describe("given many contexts over their share of the budget", () => {
    /** @scenario Contexts over the budget keep whole contexts from both ends with a marker */
    it("keeps whole contexts from the start and the end and marks the ones left out", () => {
      const contexts = Array.from(
        { length: 10 },
        (_, index) => `context ${index} ${"x".repeat(400)}`,
      );

      const fitted = fitContexts({ contexts, budget: 450 });

      expect(fitted.contexts[0]).toBe(contexts[0]);
      expect(fitted.contexts.at(-1)).toBe(contexts[9]);
      expect(fitted.contexts).toContain(
        `[... 6 contexts, ${fitted.omitted} tokens, omitted from the middle to fit the length limit ...]`,
      );
      expect(fitted.contexts).toHaveLength(5);
    });

    it("cuts a single context larger than its half keeping its own ends", () => {
      const only = `START ${"y".repeat(8_000)} FINISH`;

      const fitted = fitContexts({ contexts: [only], budget: 400 });

      expect(fitted.contexts).toHaveLength(1);
      expect(fitted.contexts[0]).toContain("START");
      expect(fitted.contexts[0]).toContain("FINISH");
      expect(fitted.omitted).toBeGreaterThan(0);
    });
  });

  describe("given a judge result whose failing answers were already applied", () => {
    /** @scenario A decision model's answer reads the judge's failing answers too */
    it("reads the same verdict when applied again", () => {
      const engine = judge({ resultType: "pass_fail", failOn: ["true"] });
      const once = failOnApplied({
        engine,
        result: { status: "processed", passed: true, score: 1 },
      });

      expect(once).toMatchObject({ passed: false, score: 0, label: "true" });
      expect(failOnApplied({ engine, result: once })).toEqual(once);
    });
  });

  describe("given a pass/fail judge", () => {
    /** @scenario A pass/fail judge fails on false unless the evaluator marks another answer */
    it("fails on false by default and on true when failOn says so", () => {
      const plain = judge({ resultType: "pass_fail" });
      const inverted = judge({ resultType: "pass_fail", failOn: ["true"] });
      const answer = (engine: EvaluatorJudgeEngine, result: boolean) =>
        llmJudgeResultOf({ engine, verdict: { reasoning: "r", result }, costUsd: null });

      expect(answer(plain, true)).toMatchObject({ passed: true, score: 1 });
      expect(answer(plain, false)).toMatchObject({ passed: false, score: 0 });
      expect(answer(inverted, true)).toMatchObject({ passed: false, score: 0 });
      expect(answer(inverted, false)).toMatchObject({ passed: true, score: 1 });
    });
  });

  describe("given a category judge whose failOn is unsolved", () => {
    /** @scenario A category answer marked as failing fails the run */
    it("fails unsolved and passes solved, recording the label", () => {
      const engine = judge({ resultType: "category", failOn: ["unsolved"] });
      const answer = (label: string) =>
        llmJudgeResultOf({ engine, verdict: { reasoning: "r", label }, costUsd: null });

      expect(answer("unsolved")).toMatchObject({ label: "unsolved", passed: false });
      expect(answer("solved")).toMatchObject({ label: "solved", passed: true });
    });
  });

  describe("given a category judge with no failOn", () => {
    /** @scenario A category judge with no failing answers records its label with no verdict */
    it("records the label and no pass or fail", () => {
      const result = llmJudgeResultOf({
        engine: judge({ resultType: "category" }),
        verdict: { reasoning: "r", label: "solved" },
        costUsd: null,
      });

      expect(result).toEqual({ status: "processed", details: "r", label: "solved" });
    });
  });

  describe("given a score judge", () => {
    /** @scenario A score judge records its score with no verdict */
    it("records the score and no pass or fail", () => {
      const result = llmJudgeResultOf({
        engine: judge({ resultType: "score" }),
        verdict: { reasoning: "r", score: 0.7 },
        costUsd: null,
      });

      expect(result).toEqual({ status: "processed", details: "r", score: 0.7 });
    });
  });

  describe("given a judge call that answered with a justification and a cost", () => {
    /** @scenario The judge's justification and cost are recorded on the run */
    it("records the justification as details and the cost in USD, and no cost when unpriced", () => {
      const engine = judge({ resultType: "pass_fail" });
      const verdict = { reasoning: "The output thanks the user.", result: true };

      expect(llmJudgeResultOf({ engine, verdict, costUsd: 0.0004 })).toMatchObject({
        details: "The output thanks the user.",
        cost: { amount: 0.0004, currency: "USD" },
      });
      expect(llmJudgeResultOf({ engine, verdict, costUsd: null })).not.toHaveProperty("cost");
    });
  });
});

describe("Feature: An online evaluation's LLM judge reuses a cached prompt prefix", () => {
  const SYSTEM_PROMPT = "You are ACME's support agent. Never promise refunds.";
  const settings = llmJudgeSettingsOf({
    resultType: "pass_fail",
    settings: {
      model: "anthropic/claude-sonnet-4-5",
      prompt: "Return false when {{output}} breaks a rule in {{system_prompt}}",
    },
  });

  function partsOf(request: ReturnType<typeof askOf>) {
    const [turn] = request.messages;
    if (turn?.role !== "user") throw new Error("expected one user turn");
    return turn.content.map((part) => (part.type === "text" ? part : null));
  }

  function requestFor(data: Record<string, unknown>) {
    return askOf(
      llmJudgeRequestOf({
        resultType: "pass_fail",
        settings,
        data,
        stableVariables: ["system_prompt"],
      }),
    );
  }

  describe("given two traces with the same stable system prompt and different content", () => {
    /** @scenario The cached prefix is byte-identical across traces that share their stable content */
    it("sends the same system turn and the same stable part, and only the part after differs", () => {
      const first = requestFor({
        system_prompt: SYSTEM_PROMPT,
        input: "hi",
        output: "Refund done",
      });
      const second = requestFor({ system_prompt: SYSTEM_PROMPT, input: "yo", output: "No refund" });

      expect(first.system).toBe(second.system);
      const [stableA, traceA] = partsOf(first);
      const [stableB, traceB] = partsOf(second);
      expect(stableA).toEqual(stableB);
      expect(stableA).toMatchObject({ cacheBreakpoint: true });
      expect(stableA?.text).toContain(`## system_prompt\n${SYSTEM_PROMPT}`);
      expect(stableA?.text).not.toContain("hi");
      expect(traceA?.text).not.toBe(traceB?.text);
    });
  });

  describe("given a judge written as messages with a stable variable", () => {
    const requestWith = (system: string) =>
      askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings: llmJudgeSettingsOf({
            resultType: "pass_fail",
            settings: {
              messages: [
                { role: "system", content: system },
                { role: "user", content: "Is it allowed? {{output}}" },
              ],
            },
          }),
          data: { system_prompt: SYSTEM_PROMPT, output: "Refund done" },
          stableVariables: ["system_prompt"],
        }),
      );

    /** @scenario "A system message holding the trace's own text marks no cached prefix" */
    it("marks the stable block only while the system message reads nothing of the trace", () => {
      const [marked] = partsOf(requestWith("You check answers."));
      expect(marked).toMatchObject({ cacheBreakpoint: true });

      const perTrace = requestWith("You check this answer: {{output}}");
      const [unmarked] = partsOf(perTrace);
      expect(unmarked?.text).toContain(SYSTEM_PROMPT);
      expect(unmarked).not.toHaveProperty("cacheBreakpoint");
      expect(perTrace.stableText).toBe("");
    });
  });

  describe("given a prompt that names a stable variable", () => {
    /** @scenario A stable variable is sent once, in the stable block, and the task points at it */
    it("fills its placeholder with a pointer to the stable block, not the value again", () => {
      const request = requestFor({ system_prompt: SYSTEM_PROMPT, input: "hi", output: "ok" });

      const [, trace] = partsOf(request);
      expect(trace?.text).toContain('"system_prompt" in the stable context above');
      expect(trace?.text).not.toContain(SYSTEM_PROMPT);
      expect(trace).not.toHaveProperty("cacheBreakpoint");
    });
  });

  describe("given a stable variable the run does not carry or carries empty", () => {
    /** @scenario A stable variable the run does not carry sends no stable block */
    it("sends one unmarked part, as a judge with nothing stable does", () => {
      for (const data of [{ output: "ok" }, { output: "ok", system_prompt: "  " }]) {
        const parts = partsOf(requestFor(data));
        expect(parts).toHaveLength(1);
        expect(parts[0]).not.toHaveProperty("cacheBreakpoint");
      }
    });
  });

  describe("given a judge whose only content is stable", () => {
    /** @scenario A judge whose only content is stable still asks */
    it("asks instead of skipping with no content", () => {
      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings,
        data: { input: "The whole conversation" },
        stableVariables: ["input"],
      });

      expect(request.kind).toBe("ask");
    });

    /** @scenario A judge whose only content is stable still asks */
    it("asks under a small token budget too", () => {
      const tight = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { model: "anthropic/claude-sonnet-4-5", prompt: "Judge it", max_tokens: 400 },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings: tight,
        data: { system_instructions: "Never promise refunds. ".repeat(200) },
        stableVariables: ["system_instructions"],
      });

      expect(request.kind).toBe("ask");
    });

    /** @scenario A stable-only judge whose budget leaves no room for the stable content says so */
    it("skips naming the token budget when no stable value fits", () => {
      const tiny = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { model: "anthropic/claude-sonnet-4-5", prompt: "Judge it", max_tokens: 120 },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings: tiny,
        data: { rubric: "Never promise refunds. ".repeat(200) },
        stableVariables: ["rubric"],
      });

      expect(request).toEqual({
        kind: "skip",
        details: "The maximum of 120 tokens leaves no room for the stable content",
        reason: "evaluator_input_too_large",
      });
    });
  });

  describe("given a stable value larger than the judge's whole budget", () => {
    const small = llmJudgeSettingsOf({
      resultType: "pass_fail",
      settings: {
        model: "anthropic/claude-sonnet-4-5",
        prompt: "Judge {{output}}",
        max_tokens: 2000,
      },
    });
    const huge = `start ${"policy line. ".repeat(4000)} end`;

    function oversizedFor(output: string) {
      return llmJudgeRequestOf({
        resultType: "pass_fail",
        settings: small,
        data: { system_prompt: huge, input: "hi", output },
        stableVariables: ["system_prompt"],
      });
    }

    /** @scenario A stable value too large for the budget is cut, and the judge still asks */
    it("cuts the stable value keeping both ends and still asks", () => {
      const request = askOf(oversizedFor("Refund done"));

      const [stable, trace] = partsOf(request);
      expect(stable?.text.length).toBeLessThan(huge.length);
      expect(stable?.text).toContain("start");
      expect(stable?.text).toContain("end");
      expect(trace?.text).toContain("Refund done");
    });

    /** @scenario A stable value too large for the budget is cut, and the judge still asks */
    it("leaves the per-trace content its room when the task itself is long", () => {
      const longTask = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: {
          model: "anthropic/claude-sonnet-4-5",
          prompt: `${"rule ".repeat(560)}{{output}}`,
          max_tokens: 2000,
        },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings: longTask,
        data: { system_prompt: huge, input: "hi", output: "Refund done" },
        stableVariables: ["system_prompt"],
      });

      expect(request.kind).toBe("ask");
    });

    /** @scenario A stable value too large for the budget is cut, and the judge still asks */
    it("asks with an oversized stable value whenever it would ask without one", () => {
      const kinds = Array.from({ length: 300 }, (_, step) => {
        const settingsOf = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: {
            model: "anthropic/claude-sonnet-4-5",
            prompt: `${"rule ".repeat(600 + step)}{{output}}`,
            max_tokens: 2000,
          },
        });
        const data = { input: "hi", output: "Refund done" };
        const without = llmJudgeRequestOf({ resultType: "pass_fail", settings: settingsOf, data });
        const withStable = llmJudgeRequestOf({
          resultType: "pass_fail",
          settings: settingsOf,
          data: { ...data, system_prompt: huge },
          stableVariables: ["system_prompt"],
        });
        return { without: without.kind, withStable: withStable.kind };
      });

      expect(kinds.some(({ without }) => without === "ask")).toBe(true);
      expect(kinds.filter(({ without }) => without === "ask")).toEqual(
        kinds
          .filter(({ without }) => without === "ask")
          .map(() => ({ without: "ask", withStable: "ask" })),
      );
    });

    /** @scenario A stable value too large for the budget is cut, and the judge still asks */
    it("cuts it the same way for every trace, so the prefix stays byte-identical", () => {
      const [stableA] = partsOf(askOf(oversizedFor("Refund done")));
      const [stableB] = partsOf(askOf(oversizedFor("No refund")));

      expect(stableA).toEqual(stableB);
    });

    /** @scenario A stable value too large for the budget is cut, and the judge still asks */
    it("cuts it the same way for a trace whose input and output are empty", () => {
      const [withContent] = partsOf(askOf(oversizedFor("Refund done")));
      const stableOnly = askOf(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings: small,
          data: { system_prompt: huge, input: "", output: "" },
          stableVariables: ["system_prompt"],
        }),
      );

      expect(partsOf(stableOnly)[0]).toEqual(withContent);
    });
  });
});
