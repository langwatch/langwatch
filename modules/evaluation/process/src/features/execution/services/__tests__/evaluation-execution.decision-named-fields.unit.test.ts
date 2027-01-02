/**
 * @vitest-environment node
 * What a decision judge is asked about the variables a statement selects.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeCall,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  CAT,
  dataUriOf,
  project,
  PROJECT,
  textOf,
} from "../../../../__tests__/support/judge-media.fixtures.ts";
import { draftDataOfVariables } from "../../../../rules/evaluation-dispatch.rules.ts";
import { EvaluationVerdictRunService } from "../evaluation-verdict-run.service.ts";

const PROMPT = "Does {{output}} follow {{policy}}?";
const DECISION: EvaluatorEngine = { kind: "decision", resultType: "pass_fail" };
const DECIDES = { engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: PROMPT };
const SELECTED = { TraceId: "trace-1", output: "It ships tomorrow.", policy: "Ship in a day." };
const ASKED = {
  instructions: "Does {{output}} follow the policy below?",
  text: "# Output\nIt ships tomorrow.\n\n# Policy\nShip in a day.",
};

const askedOf = (calls: readonly InstantEvalJudgeCall[]) =>
  calls.map(({ questions, text }) => ({ instructions: questions[0]?.instructions, text }));

describe("given a decision judge whose prompt names a variable a statement selects", () => {
  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it.each([true, false])("reads it on a trace, with the editor flag %s", async (isMediaOn) => {
    const { judgeOnline, decisions } = project({ isMediaOn });

    await judgeOnline({ ...DECIDES, variables: SELECTED });

    expect(askedOf(decisions)).toEqual([ASKED]);
  });

  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it("reads it beside the transcript of a conversation", async () => {
    const { judgeOnline, decisions } = project({ trace: { metadata: { thread_id: "c-1" } } });
    const prompt = "Does {{conversation}} follow {{policy}}?";
    const variables = { ConversationId: "c-1", conversation: "User: hi", policy: "Be kind." };

    await judgeOnline({ ...DECIDES, prompt, level: "thread", variables });

    expect(askedOf(decisions)).toEqual([
      {
        instructions: "Does the conversation below follow the policy below?",
        text: "# Conversation\nUser: hi\n\n# Policy\nBe kind.",
      },
    ]);
  });

  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it("reads it in a test and in an evaluation of stored traces", async () => {
    const { service, decisions } = project();
    const evaluatorType = "langevals/llm_boolean";

    await EvaluationVerdictRunService.create({ execution: service }).runDraft({
      projectId: PROJECT,
      evaluatorType,
      data: draftDataOfVariables({ evaluatorType, variables: SELECTED }),
      settings: { model: DECIDES.model, prompt: PROMPT },
      engine: DECISION,
    });

    expect(askedOf(decisions)).toEqual([ASKED]);
  });

  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it("keeps its extra questions and its examples", async () => {
    const { judgeOnline, decisions } = project();
    const tone = { id: "tone", kind: "boolean", instructions: "Is it polite?" } as const;
    const corrected = {
      annotationId: "annotation-1",
      variables: { output: "Never.", policy: "Ship in a day." },
      expected: { passed: false },
      note: "It refuses",
    };
    const engine: EvaluatorEngine = { ...DECISION, questions: [tone], examples: [corrected] };

    await judgeOnline({ ...DECIDES, engine, variables: SELECTED });

    expect(decisions[0]?.text).toBe(ASKED.text);
    const [verdict, extra] = decisions[0]?.questions ?? [];
    expect(verdict?.instructions).toMatch(/^Does {{output}} follow the policy below\?\n\n/);
    expect(verdict?.instructions).toContain("It refuses");
    expect(extra).toMatchObject(tone);
  });

  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it("names an image in the variable, which a model that reads text is not sent", async () => {
    const { judgeOnline, decisions } = project();
    const policy = `Ship in a day. ![a cat](${dataUriOf(CAT)})`;

    const result = await judgeOnline({ ...DECIDES, variables: { ...SELECTED, policy } });

    expect(decisions[0]?.text).toContain("# Policy\nShip in a day.");
    expect(decisions[0]?.text).not.toContain("base64");
    expect(result.details).toMatch(/did not get .*policy/);
  });

  /** @scenario "A decision judge reads the variables an online evaluation selects" */
  it("judges again when the variable changes, and reuses the verdict when it does not", async () => {
    const { judgeOnline, decisions } = project({ keepsVerdicts: true });

    for (const policy of ["Ship in a day.", "Ship in a day.", "Ship in a week."]) {
      await judgeOnline({ ...DECIDES, variables: { ...SELECTED, policy } });
    }

    expect(decisions.map(({ text }) => text.split("\n").at(-1))).toEqual([
      "Ship in a day.",
      "Ship in a week.",
    ]);
  });

  /** @scenario "A field that was given empty reads as empty in a decision judge's question" */
  it.each(["", "  ", null])("reads %j as the LLM judge does, as no text", async (policy) => {
    const { judgeOnline, calls, decisions } = project();
    const variables = { ...SELECTED, policy };

    await judgeOnline({ ...DECIDES, variables });
    await judgeOnline({ prompt: PROMPT, variables });

    expect(askedOf(decisions)).toEqual([
      { instructions: "Does {{output}} follow ?", text: "# Output\nIt ships tomorrow." },
    ]);
    expect(textOf(calls[0])).not.toContain("{{policy}}");
  });
});
