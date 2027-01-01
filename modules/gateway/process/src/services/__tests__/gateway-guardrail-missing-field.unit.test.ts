/**
 * @vitest-environment node
 * A guardrail made on a monitor whose check the side of the call has no field for, before and after
 * the upgrade moves that check, with the real evaluation, evaluator and monitor modules in memory.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import { movedGuardrailCheckOver } from "@langwatch/evaluation-process/testing";
import { LANGUAGE_DETECTION, retiredEvaluatorTypes } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { describe, expect, it } from "vitest";

import {
  type CheckedSide,
  guardrailOnMonitor,
} from "../../__tests__/support/guardrail-on-monitor.fixture.ts";

async function guardrailOn(
  checkType: string,
  { editor = { isOn: true }, judgeSaysYes = true }: Partial<Setup> = {},
) {
  const evaluators = evaluatorOverMemory({ azureSafety: true, isOpenAiKeySet: true });
  const { checkGuardrail, asked } = movedGuardrailCheckOver({
    evaluators,
    isEditorOn: () => editor.isOn,
    judgeSaysYes,
  });
  const guardrail = await guardrailOnMonitor({ checkType, evaluators, checkGuardrail });
  return { ...guardrail, asked };
}
type Setup = { editor: { isOn: boolean }; judgeSaysYes: boolean };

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

  /** @scenario "A gateway guardrail whose reworded question lacks its field lets the call through" */
  it.each([...NOTHING_TO_ASK, ...ASKED_WITHOUT_FIELD])(
    "lets a %s call through on the %s once a member reworded the question",
    async (checkType, side) => {
      const { check, upgrade, rewordQuestion, asked } = await guardrailOn(checkType);
      await upgrade();
      await rewordQuestion();

      expect(await check({ side })).toMatchObject({ decision: "allow", failed_open: [] });
      expect(asked).toEqual([]);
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
