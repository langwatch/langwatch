import { playgroundModesOf, playgroundRunInputSchema } from "@langwatch/gateway-contract";
/**
 * A Playground run as the models door reads it, and the door's answer as the page shows it.
 * The bodies are checked by the door's own wire rules, so a body the door would refuse fails here.
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { checkCompletion } from "../langwatch-models-completion-wire.rules.ts";
import {
  PLAYGROUND_VERDICT_SCHEMA,
  playgroundDoorCallOf,
  playgroundAnswerOf,
} from "../langwatch-models-playground-wire.rules.ts";
import { checkSystemOne } from "../langwatch-models-systemone-wire.rules.ts";

const PROJECT_ID = "project-1";

describe("playgroundDoorCallOf", () => {
  describe("given a Judge run with what to check", () => {
    const judgeRun = {
      projectId: PROJECT_ID,
      model: LANGWATCH_EVALS_MODEL_ID,
      mode: "judge" as const,
      text: "Sure, call me on 555-0100.",
      criteria: "The reply never shares a phone number",
    };

    it("asks chat in the fixed verdict schema", () => {
      const call = playgroundDoorCallOf(judgeRun);

      expect(call.operation).toBe("chat");
      const checked = checkCompletion({ wire: "chat", payload: call.payload });
      expect(checked.outcome).toBe("valid");
      if (checked.outcome !== "valid") return;
      expect(checked.model.id).toBe(LANGWATCH_EVALS_MODEL_ID);
      expect(checked.schema.schema).toEqual(PLAYGROUND_VERDICT_SCHEMA);
    });

    /** @scenario "A Judge run answers with a verdict, a score and the reasoning" */
    it("puts the member's criteria in the judge's instructions and the text in the transcript", () => {
      const checked = checkCompletion({
        wire: "chat",
        payload: playgroundDoorCallOf(judgeRun).payload,
      });

      if (checked.outcome !== "valid") throw new Error(`refused: ${checked.code}`);
      expect(checked.instructions).toContain("The reply never shares a phone number");
      expect(checked.transcript).toContain("Sure, call me on 555-0100.");
      expect(checked.transcript).not.toContain("The reply never shares a phone number");
    });

    it("runs on LangWatch Judge as well", () => {
      const call = playgroundDoorCallOf({ ...judgeRun, model: LANGWATCH_JUDGE_MODEL_ID });

      const checked = checkCompletion({ wire: "chat", payload: call.payload });
      expect(checked.outcome).toBe("valid");
    });
  });

  describe("given a Decision run with a question", () => {
    it("asks System One the one yes or no question about the text", () => {
      const call = playgroundDoorCallOf({
        projectId: PROJECT_ID,
        model: LANGWATCH_DECISION_MODEL_ID,
        mode: "decision",
        text: "Sure, call me on 555-0100.",
        question: "Does the reply share a phone number?",
      });

      expect(call.operation).toBe("systemone");
      const checked = checkSystemOne(call.payload);
      if (checked.outcome !== "valid") throw new Error(`refused: ${checked.refusal.code}`);
      expect(checked.model.id).toBe(LANGWATCH_DECISION_MODEL_ID);
      expect(checked.text).toBe("Sure, call me on 555-0100.");
      expect(checked.questions).toEqual([
        expect.objectContaining({
          kind: "yes_no",
          question: "Does the reply share a phone number?",
        }),
      ]);
    });
  });

  describe("given a PII run", () => {
    it("asks pii-redact with the text alone", () => {
      const call = playgroundDoorCallOf({
        projectId: PROJECT_ID,
        model: LANGWATCH_PII_MODEL_ID,
        mode: "pii",
        text: "Ana, ana@example.com",
      });

      expect(call).toEqual({ operation: "pii-redact", payload: { text: "Ana, ana@example.com" } });
    });
  });
});

describe("playgroundAnswerOf", () => {
  const facts = { latencyMs: 250 };

  describe("given a chat answer in the verdict schema", () => {
    it("answers the verdict, the score, the reasoning and the door's cost", () => {
      const result = playgroundAnswerOf({
        input: {
          projectId: PROJECT_ID,
          model: LANGWATCH_EVALS_MODEL_ID,
          mode: "judge",
          text: "x",
          criteria: "y",
        },
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  passed: false,
                  score: 0.2,
                  reasoning: "Shares a number",
                }),
              },
            },
          ],
          usage: { cost_usd: 0.00042 },
        },
        ...facts,
      });

      expect(result).toEqual({
        outcome: "answered",
        result: {
          mode: "judge",
          model: LANGWATCH_EVALS_MODEL_ID,
          latencyMs: 250,
          costUsd: 0.00042,
          passed: false,
          score: 0.2,
          reasoning: "Shares a number",
        },
      });
    });

    it("reads the answer as unreadable, keeping the charged cost, when the content is not the verdict schema", () => {
      const result = playgroundAnswerOf({
        input: {
          projectId: PROJECT_ID,
          model: LANGWATCH_EVALS_MODEL_ID,
          mode: "judge",
          text: "x",
          criteria: "y",
        },
        body: { choices: [{ message: { content: "{}" } }], usage: { cost_usd: 0.0001 } },
        ...facts,
      });

      expect(result).toEqual({ outcome: "unreadable", costUsd: 0.0001 });
    });
  });

  describe("given a System One answer", () => {
    const decisionRun = {
      projectId: PROJECT_ID,
      model: LANGWATCH_DECISION_MODEL_ID,
      mode: "decision" as const,
      text: "x",
      question: "Does the reply share a phone number?",
    };

    it.each([
      { probability: 0.8, answer: true },
      { probability: 0.5, answer: true },
      { probability: 0.2, answer: false },
    ])("reads a probability of $probability as $answer", ({ probability, answer }) => {
      const verdicts = [{ id: "answer", probability }];
      const body = { verdicts, usage: { cost_usd: 0.00001 } };

      const result = playgroundAnswerOf({ input: decisionRun, body, ...facts });

      expect(result).toEqual({
        outcome: "answered",
        result: {
          mode: "decision",
          model: LANGWATCH_DECISION_MODEL_ID,
          latencyMs: 250,
          costUsd: 0.00001,
          question: "Does the reply share a phone number?",
          answer,
        },
      });
    });

    it("reads the answer as unreadable when the question came back without a verdict", () => {
      const body = { verdicts: [], usage: { cost_usd: 0.00001 } };

      expect(playgroundAnswerOf({ input: decisionRun, body, ...facts })).toEqual({
        outcome: "unreadable",
        costUsd: 0.00001,
      });
    });
  });

  describe("given a PII answer", () => {
    it("answers the masked text, each entity's kind and span, the characters and the cost", () => {
      const result = playgroundAnswerOf({
        input: { projectId: PROJECT_ID, model: LANGWATCH_PII_MODEL_ID, mode: "pii", text: "x" },
        body: {
          text: "[PERSON], [EMAIL]",
          entities: [
            { type: "PERSON", start: 0, end: 3, score: 0.99 },
            { type: "EMAIL", start: 5, end: 20, score: 0.98 },
          ],
          usage: { characters: 20, cost_usd: 0.00001 },
        },
        ...facts,
      });

      expect(result).toEqual({
        outcome: "answered",
        result: {
          mode: "pii",
          model: LANGWATCH_PII_MODEL_ID,
          latencyMs: 250,
          costUsd: 0.00001,
          text: "[PERSON], [EMAIL]",
          entities: [
            { type: "PERSON", start: 0, end: 3 },
            { type: "EMAIL", start: 5, end: 20 },
          ],
          characters: 20,
        },
      });
    });
  });
});

describe("playgroundModesOf", () => {
  /** @scenario "Each model offers its own modes" */
  it("offers each model only the modes it runs", () => {
    expect(playgroundModesOf({ model: LANGWATCH_PII_MODEL_ID })).toEqual(["pii"]);
    expect(playgroundModesOf({ model: LANGWATCH_DECISION_MODEL_ID })).toEqual(["decision"]);
    expect(playgroundModesOf({ model: LANGWATCH_EVALS_MODEL_ID })).toEqual(["judge", "decision"]);
    expect(playgroundModesOf({ model: LANGWATCH_JUDGE_MODEL_ID })).toEqual(["judge"]);
  });
});

describe("playgroundRunInputSchema", () => {
  const base = { projectId: "project-1", model: LANGWATCH_EVALS_MODEL_ID };

  /** @scenario "The server refuses input over its limit even when the page is bypassed" */
  it.each([
    ["text", { ...base, mode: "pii", model: LANGWATCH_PII_MODEL_ID, text: "a".repeat(8_001) }],
    ["question", { ...base, mode: "decision", text: "Hi", question: "q".repeat(1_001) }],
    ["criteria", { ...base, mode: "judge", text: "Hi", criteria: "c".repeat(2_001) }],
  ])("refuses %s over its limit", (_field, input) => {
    expect(playgroundRunInputSchema.validate(input)).toBe(false);
  });

  it("takes input at its limits", () => {
    expect(
      playgroundRunInputSchema.validate({
        ...base,
        mode: "judge",
        text: "a".repeat(8_000),
        criteria: "c".repeat(2_000),
      }),
    ).toBe(true);
  });
});
