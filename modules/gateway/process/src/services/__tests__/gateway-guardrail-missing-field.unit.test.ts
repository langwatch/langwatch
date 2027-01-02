/**
 * @vitest-environment node
 * A guardrail made on a monitor whose check the side of the call has no field for, before and after
 * the upgrade moves that check, with the real evaluation, evaluator and monitor modules in memory.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import {
  instantEvalGuardrailCheckOver,
  movedGuardrailCheckOver,
} from "@langwatch/evaluation-process/testing";
import { LANGUAGE_DETECTION, retiredEvaluatorTypes } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import {
  type CheckedSide,
  guardrailOnMonitor,
} from "../../__tests__/support/guardrail-on-monitor.fixture.ts";

const OTHER_MODEL = "openai/gpt-5-mini";

async function guardrailOn(
  checkType: string,
  { editor = { isOn: true }, judgeSaysYes = true, enabledFlags = [] }: Partial<Setup> = {},
) {
  const evaluators = evaluatorOverMemory({ azureSafety: true, isOpenAiKeySet: true, enabledFlags });
  const { checkGuardrail, asked } = movedGuardrailCheckOver({
    evaluators,
    isEditorOn: () => editor.isOn,
    judgeSaysYes,
  });
  const guardrail = await guardrailOnMonitor({ checkType, evaluators, checkGuardrail });
  return { ...guardrail, asked };
}
type Setup = {
  editor: { isOn: boolean };
  judgeSaysYes: boolean;
  /** The flags a member's own save of the evaluator reads. */
  enabledFlags: readonly string[];
};

/** What both failure modes answer on both sides of a call. */
async function answersOf({ check }: Pick<Awaited<ReturnType<typeof guardrailOn>>, "check">) {
  const answers: Record<string, string> = {};
  for (const side of ["request", "response"] as const) {
    for (const failureMode of ["FAIL_CLOSED", "FAIL_OPEN"] as const) {
      const { decision, failed_open } = await check({ side, failureMode });
      answers[`${side} ${failureMode}`] = `${decision}, ${failed_open.length} let through`;
    }
  }
  return answers;
}

/** The sides of a call that lack a field the check requires, where no judge was asked before. */
const NOTHING_TO_ASK: [string, CheckedSide][] = [
  ["ragas/bleu_score", "request"],
  ["ragas/bleu_score", "response"],
  ["ragas/rouge_score", "request"],
  ["ragas/rouge_score", "response"],
  ["langevals/off_topic", "response"],
  ["langevals/sentiment", "response"],
  ["azure/jailbreak", "response"],
  ["azure/prompt_injection", "response"],
];
/** Those where its judge was asked without the field. */
const ASKED_WITHOUT_FIELD: [string, CheckedSide][] = [
  [LANGUAGE_DETECTION, "request"],
  ["langevals/llm_answer_match", "request"],
  ["langevals/llm_answer_match", "response"],
];

describe("a guardrail made on a monitor of an older check", () => {
  const cases = retiredEvaluatorTypes().flatMap((checkType) =>
    [true, false].flatMap((isOn) =>
      [true, false].map((judgeSaysYes) => ({ checkType, isOn, judgeSaysYes })),
    ),
  );

  /** @scenario "A gateway guardrail on a moved check answers as before the upgrade" */
  it.each(cases)(
    "answers the same after the move: $checkType, editor on $isOn, judge says $judgeSaysYes",
    async ({ checkType, isOn, judgeSaysYes }) => {
      const guardrail = await guardrailOn(checkType, { editor: { isOn }, judgeSaysYes });
      const before = await answersOf(guardrail);
      const askedBefore = guardrail.asked.length;

      await guardrail.upgrade();

      expect((await guardrail.saved()).evaluatorType).not.toBe(checkType);
      expect(await answersOf(guardrail)).toEqual(before);
      expect(guardrail.asked).toHaveLength(2 * askedBefore);
    },
  );

  /** @scenario "A gateway guardrail on a moved check answers as before the upgrade" */
  it.each(NOTHING_TO_ASK)("lets every %s call through on the %s", async (checkType, side) => {
    const { check, upgrade, asked } = await guardrailOn(checkType);

    for (const pass of ["before", "after"]) {
      expect(await check({ side }), pass).toMatchObject({ decision: "allow", failed_open: [] });
      await upgrade();
    }
    expect(asked).toEqual([]);
  });

  /** @scenario "A gateway guardrail on a moved check goes on when the editor is switched off" */
  it.each([...NOTHING_TO_ASK, ...ASKED_WITHOUT_FIELD])(
    "lets a %s call through on the %s with the editor on, and after it is switched off",
    async (checkType, side) => {
      const editor = { isOn: true };
      // A "yes" to the language question says that the reply is in another language.
      const judgeSaysYes = checkType !== LANGUAGE_DETECTION;
      const { check, upgrade } = await guardrailOn(checkType, { editor, judgeSaysYes });
      await upgrade();

      expect(await check({ side })).toMatchObject({ decision: "allow" });
      editor.isOn = false;
      expect(await check({ side })).toMatchObject({ decision: "allow" });
    },
  );

  /** @scenario "A gateway guardrail with a reworded question is judged on the texts it gets" */
  it.each(cases)(
    "answers as a judge a member wrote once the question was reworded: $checkType, editor on $isOn, judge says $judgeSaysYes",
    async ({ checkType, isOn, judgeSaysYes }) => {
      const setup = { editor: { isOn }, judgeSaysYes };
      const moved = await guardrailOn(checkType, setup);
      await moved.upgrade();
      await moved.rewordQuestion();
      const enabledFlags = ["release_online_evaluations_editor"];
      const written = await guardrailOn("langevals/llm_boolean", { ...setup, enabledFlags });
      await written.change(await moved.saved());

      expect(await answersOf(moved)).toEqual(await answersOf(written));
      expect(moved.asked).toEqual(written.asked);
      expect(moved.asked).not.toEqual([]);
    },
  );

  /** @scenario "A gateway guardrail with a reworded question is judged on the texts it gets" */
  it.each(
    [...NOTHING_TO_ASK, ...ASKED_WITHOUT_FIELD].flatMap(([checkType, side]) =>
      [true, false].map((isOn) => ({ checkType, side, isOn })),
    ),
  )(
    "counts the verdict of a reworded $checkType on the $side, editor on $isOn",
    async ({ checkType, side, isOn }) => {
      const decisions = new Set<string>();
      for (const judgeSaysYes of [true, false]) {
        const setup = { editor: { isOn }, judgeSaysYes };
        const { check, upgrade, rewordQuestion, asked } = await guardrailOn(checkType, setup);
        await upgrade();
        await rewordQuestion();

        const { decision, failed_open } = await check({ side });
        decisions.add(decision);
        expect(failed_open).toEqual([]);
        expect(asked).toHaveLength(1);
      }
      // A sentiment names a category, which passes nothing and fails nothing.
      const isCategory = checkType === "langevals/sentiment";
      expect(decisions.has("block")).toBe(!isCategory);
    },
  );

  /** @scenario "A gateway guardrail with a reworded question is judged on the texts it gets" */
  it.each([true, false])(
    "judges a reworded check a guardrail names as its evaluator, editor on %s",
    async (isOn) => {
      const evaluators = evaluatorOverMemory({ azureSafety: true, isOpenAiKeySet: true });
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => ({
        outcome: "judged",
        judgement: {
          verdicts: [{ questionId: "judge", probability: 0.1 }],
          inputTokens: 400,
          isTextTruncated: false,
        },
        priceUsd: 0.0001,
      }));
      const { checkGuardrail } = instantEvalGuardrailCheckOver({
        judges: { judge },
        isEditorOn: isOn,
        overrides: { evaluators, editorFlag: { isOn: async () => isOn } },
      });
      const { check, upgrade, rewordQuestion } = await guardrailOnMonitor({
        checkType: "langevals/llm_answer_match",
        evaluators,
        checkGuardrail,
        variables: { input: "input", expected_output: "input", output: "output" },
      });
      await upgrade();
      await rewordQuestion({ model: INSTANT_EVAL_JUDGE_MODEL_ID });

      // The request that comes with this reply has no text.
      const answer = await check({ side: "response" });
      expect(answer).toMatchObject({ decision: "block", failed_open: [] });
      expect(judge, answer.reason ?? "").toHaveBeenCalledTimes(1);
    },
  );

  /** @scenario "Only another question makes a moved check a reworded one" */
  it.each([...NOTHING_TO_ASK, ...ASKED_WITHOUT_FIELD])(
    "keeps the rules of a moved %s on the %s when only its model and threshold change",
    async (checkType, side) => {
      const { check, upgrade, saved, change, asked } = await guardrailOn(checkType);
      await upgrade();
      const before = await check({ side });
      const { evaluatorType, settings } = await saved();
      await change({
        evaluatorType,
        settings: { ...settings, model: OTHER_MODEL, threshold: 0.7 },
      });

      const askedBefore = asked.length;
      expect(await check({ side })).toEqual(before);
      expect(asked).toHaveLength(2 * askedBefore);
    },
  );

  /** @scenario "A gateway guardrail that blocks for a missing field names it" */
  it("names the check and the field when one that was never moved blocks", async () => {
    const { check } = await guardrailOn("langevals/exact_match");

    const { decision, reason } = await check({ side: "response" });

    expect(decision).toBe("block");
    expect(reason).toContain("expected_output");
    expect(reason).toContain("Exact Match");
  });

  /** @scenario "A gateway guardrail that fails for another known reason keeps its text to itself" */
  it("does not repeat the text of any other known error", async () => {
    const { check } = await guardrailOnMonitor({
      checkType: "langevals/exact_match",
      evaluators: evaluatorOverMemory({ azureSafety: true, isOpenAiKeySet: true }),
      checkGuardrail: () => Promise.reject(new EvaluatorExecutionError("region-7 refused the run")),
    });

    expect(await check()).toMatchObject({
      decision: "block",
      reason: "guardrail evaluator failed to run",
    });
  });
});
