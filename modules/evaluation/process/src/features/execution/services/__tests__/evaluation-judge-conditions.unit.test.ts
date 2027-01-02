/**
 * The conditions in a judge's prompt, settled on the values that judge is given.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { project } from "../../../../__tests__/support/judge-media.fixtures.ts";

const PROMPT = "Judge {{output}}.{% if policy %} Follow {{policy}}.{% endif %}";
const TALK = "Read {% if conversation %}{{conversation}}{% else %}{{output}}{% endif %}.";
const POLICY = { policy: "Refund within 30 days" };
const OUTPUT = { output: "No refund." };
const TURNS = { conversation: '[{"input":"Can I return it?","output":"Yes."}]' };

describe("a condition on a variable no evaluator declares", () => {
  /** @scenario "A condition is settled on every value the judge is given" */
  it("keeps the section for an LLM judge that is sent the variable", async () => {
    const { judge, calls } = project();

    await judge({ data: OUTPUT, placeholders: POLICY, prompt: PROMPT });
    await judge({ data: OUTPUT, prompt: PROMPT });

    const [withPolicy, without] = calls.map((call) => JSON.stringify(call));
    expect(withPolicy).toContain("Refund within 30 days");
    expect(withPolicy).not.toContain("{%");
    expect(without).not.toContain("Follow");
  });

  /** @scenario "A condition is settled on every value the judge is given" */
  it("settles the conditions of the judge's messages too", async () => {
    const { judge, calls } = project();
    const messages = [
      { role: "system", content: "Judge the answer." },
      { role: "user", content: PROMPT },
    ];

    await judge({ data: OUTPUT, placeholders: POLICY, messages });
    await judge({ data: OUTPUT, messages });

    const [withPolicy, without] = calls.map((call) => JSON.stringify(call));
    expect(withPolicy).toContain("Refund within 30 days");
    expect(without).not.toContain("Follow");
    expect(without).not.toContain("{%");
  });

  /** @scenario "A condition is settled on every value the judge is given" */
  it("keeps the section for a decision model that is sent the variable", async () => {
    const { judge, decisions } = project();
    const model = INSTANT_EVAL_JUDGE_MODEL_ID;

    await judge({ data: OUTPUT, placeholders: POLICY, prompt: PROMPT, model });
    await judge({ data: OUTPUT, prompt: PROMPT, model });

    const [withPolicy, without] = decisions.map((decision) => JSON.stringify(decision));
    expect(withPolicy).toContain("Refund within 30 days");
    expect(withPolicy).not.toContain("{%");
    expect(without).not.toContain("Follow");
  });
});

describe("a condition on an output that is the word null", () => {
  const prompt = "{% if output %}It said {{output}}{% else %}It said nothing{% endif %}.";
  const trace = { output: { value: "null" } };

  /** @scenario "The word null in a trace's output is a value" */
  it.each(["an LLM judge", "a decision model"])("is judged on a trace: %s", async (by) => {
    const { judgeOnline, calls, decisions } = project({ trace });
    const model = by === "a decision model" ? { model: INSTANT_EVAL_JUDGE_MODEL_ID } : {};

    await judgeOnline({ prompt, ...model });

    const asked = JSON.stringify([...calls, ...decisions]);
    expect(asked).toContain("It said");
    expect(asked).not.toContain("It said nothing");
  });

  /** @scenario "The word null in a trace's output is no value with the new editor off" */
  it.each(["an LLM judge", "a decision model"])(
    "takes the other side as before: %s",
    async (by) => {
      const { judgeOnline, calls, decisions } = project({ trace, isMediaOn: false });
      const model = by === "a decision model" ? { model: INSTANT_EVAL_JUDGE_MODEL_ID } : {};

      await judgeOnline({ prompt, ...model });

      expect(JSON.stringify([...calls, ...decisions])).toContain("It said nothing");
    },
  );
});

describe("a condition on the conversation", () => {
  /** @scenario "A conversation without a turn is no value" */
  it.each(["an LLM judge", "a decision model"])(
    "reads it only when it has a turn: %s",
    async (by) => {
      const { judge, calls, decisions } = project();
      const model = by === "a decision model" ? { model: INSTANT_EVAL_JUDGE_MODEL_ID } : {};

      await judge({ data: { ...OUTPUT, conversation: "[]" }, prompt: TALK, ...model });
      await judge({ data: { ...OUTPUT, ...TURNS }, prompt: TALK, ...model });

      const asked = [...calls, ...decisions].map((call) => JSON.stringify(call));
      expect(asked).toHaveLength(2);
      expect(asked[0]).toContain("No refund.");
      expect(asked[1]).toContain("Can I return it?");
      expect(asked[1]).not.toContain("No refund.");
    },
  );
});
