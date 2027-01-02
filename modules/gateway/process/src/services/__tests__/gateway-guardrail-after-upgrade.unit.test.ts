/**
 * @vitest-environment node
 * A guardrail made on a monitor, checked before and after the upgrade moves the project's retired
 * evaluators, with the real monitor and evaluator modules over memory.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { GuardrailCheckInput } from "@langwatch/evaluation-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { describe, expect, it } from "vitest";

import { guardrailOnMonitor } from "../../__tests__/support/guardrail-on-monitor.fixture.ts";

/** A fail-closed guardrail on the monitor of a check whose keys were never set up. */
async function guardrailOn(checkType: string) {
  const ran: GuardrailCheckInput[] = [];
  const { check, upgrade } = await guardrailOnMonitor({
    checkType,
    evaluators: evaluatorOverMemory({ isSaas: true }),
    checkGuardrail: async (input) => {
      ran.push(input);
      return { status: "evaluated", result: { status: "skipped", details: "No keys are set." } };
    },
  });
  return { check, ran, upgrade };
}

describe("a guardrail made on a monitor, after the upgrade moved the project's checks", () => {
  /** @scenario "A guardrail made on a monitor keeps letting calls through when its check never judged" */
  it.each([
    "azure/content_safety",
    "azure/jailbreak",
    "azure/prompt_injection",
    "openai/moderation",
  ])("lets the call through on %s, whose keys were never set up", async (checkType) => {
    const { check, ran, upgrade } = await guardrailOn(checkType);
    const before = await check();
    expect(before).toMatchObject({ decision: "allow" });

    for (const pass of ["first", "second"]) {
      await expect(upgrade(), pass).resolves.toMatchObject({ status: "finalized" });
      await expect(check(), pass).resolves.toEqual(before);
    }
    expect(ran.map(({ evaluatorType }) => evaluatorType)).toEqual(Array(3).fill(checkType));
  });
});
