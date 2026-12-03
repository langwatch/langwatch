/**
 * The PII model's breakers: opened by a timeout or a throttle, closed only by the probe of the
 * cool-down they are in.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS } from "../../rules/pii-redaction-model.rules.ts";
import {
  type BreakerAdmission,
  PiiRedactionModelBreakersService,
} from "../pii-redaction-model-breakers.service.ts";

describe("given a breaker whose probe was still running when it opened again", () => {
  let clock: number;
  let breakers: PiiRedactionModelBreakersService;

  const admitted = (): BreakerAdmission => {
    const admission = breakers.admit("split");
    if (admission === "refused") throw new Error("expected the call to be admitted");
    return admission;
  };

  beforeEach(() => {
    clock = 0;
    breakers = PiiRedactionModelBreakersService.create({ now: () => clock });
    breakers.open("split");
    clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS;
  });

  describe("when the older probe answers", () => {
    /** @scenario "An old probe's answer does not close a breaker opened after it" */
    it("keeps the breaker open until its own window's probe answers", () => {
      const older = admitted();
      breakers.open("split");

      breakers.settle({ kind: "split", admission: older, unavailable: false });
      expect(breakers.admit("split")).toBe("refused");

      clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS;
      breakers.settle({ kind: "split", admission: admitted(), unavailable: false });
      expect(breakers.admit("split")).toEqual({ kind: "call" });
    });
  });

  describe("when a call admitted before the breaker opened answers", () => {
    it("keeps the breaker open", () => {
      breakers.settle({ kind: "split", admission: admitted(), unavailable: false });
      const call = admitted();
      breakers.open("split");

      breakers.settle({ kind: "split", admission: call, unavailable: false });

      expect(breakers.admit("split")).toBe("refused");
    });
  });
});
