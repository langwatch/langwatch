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
import { PiiRedactionModelRetryService } from "../pii-redaction-model-retry.service.ts";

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

describe("given many single calls in flight when the model starts throttling", () => {
  describe("when every one of them fails", () => {
    /** @scenario "Calls that fail together while the breaker is open are not retried" */
    it("retries only the call that opened the breaker, as its probe", async () => {
      const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });
      const pressure: string[] = [];
      const retry = PiiRedactionModelRetryService.create({
        breakers,
        metrics: { modelPressure: (kind) => pressure.push(kind) },
      });
      const failures: (() => void)[] = [];
      let attempts = 0;
      const throttled = () => {
        attempts++;
        return new Promise<{ kind: "failed"; verdict: "unavailable" }>((settle) =>
          failures.push(() => settle({ kind: "failed", verdict: "unavailable" })),
        );
      };

      const calls = Array.from({ length: 50 }, () => {
        const admission = breakers.admit("single");
        if (admission === "refused") throw new Error("expected the call to be admitted");
        return retry.once({ kind: "single", admission, attempt: throttled });
      });
      while (failures.length > 0) {
        failures.shift()?.();
        await new Promise((tick) => setTimeout(tick, 0));
      }
      const tried = await Promise.all(calls);

      expect(attempts).toBe(51);
      expect(tried.filter((call) => call.retried)).toHaveLength(1);
      expect(pressure).toEqual(["retry"]);
      expect(breakers.admit("single")).toBe("refused");
    });
  });
});

describe("given a split try that found no slots and sent nothing", () => {
  let clock: number;
  let breakers: PiiRedactionModelBreakersService;
  let retry: PiiRedactionModelRetryService;
  let sentUnder: BreakerAdmission[];

  beforeEach(() => {
    clock = 0;
    breakers = PiiRedactionModelBreakersService.create({ now: () => clock });
    retry = PiiRedactionModelRetryService.create({ breakers, metrics: { modelPressure: () => 0 } });
    sentUnder = [];
  });

  const untriedThenAnswered = (whileWaiting: () => void) => {
    let tries = 0;
    return async (admission: BreakerAdmission) => {
      tries++;
      if (tries > 1) {
        sentUnder.push(admission);
        return { kind: "answered" as const };
      }
      whileWaiting();
      return { kind: "failed" as const, verdict: "untried" as const };
    };
  };

  const probeOfNextWindow = (): BreakerAdmission => {
    breakers.open("split");
    clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS;
    const probe = breakers.admit("split");
    if (probe === "refused") throw new Error("expected a probe");
    return probe;
  };

  describe("when another call opened the breaker while it waited", () => {
    /** @scenario "A call never sends while the breaker that admitted it has since opened" */
    it("does not retry during the cool-down", async () => {
      const tried = await retry.once({
        kind: "split",
        admission: { kind: "call" },
        attempt: untriedThenAnswered(() => breakers.open("split")),
      });

      expect(tried.retried).toBe(false);
      expect(sentUnder).toEqual([]);
    });
  });

  describe("when it was the probe and still owns the cool-down", () => {
    /** @scenario "A call never sends while the breaker that admitted it has since opened" */
    it("retries as that same probe, whose answer closes the breaker", async () => {
      const probe = probeOfNextWindow();

      const tried = await retry.once({
        kind: "split",
        admission: probe,
        attempt: untriedThenAnswered(() => undefined),
      });

      expect(tried.retried).toBe(true);
      expect(sentUnder).toEqual([probe]);
      expect(breakers.admit("split")).toEqual({ kind: "call" });
    });
  });

  describe("when the probe's cool-down was replaced by a newer one", () => {
    /** @scenario "A call never sends while the breaker that admitted it has since opened" */
    it("does not retry during the newer cool-down", async () => {
      const probe = probeOfNextWindow();

      const tried = await retry.once({
        kind: "split",
        admission: probe,
        attempt: untriedThenAnswered(() => breakers.open("split")),
      });

      expect(tried.retried).toBe(false);
      expect(sentUnder).toEqual([]);
    });
  });
});
