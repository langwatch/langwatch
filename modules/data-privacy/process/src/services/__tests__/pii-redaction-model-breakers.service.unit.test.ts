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

describe("given a closed split breaker", () => {
  let clock: number;
  let breakers: PiiRedactionModelBreakersService;

  const fail = (times: number) => {
    for (let call = 0; call < times; call++) {
      breakers.settle({ kind: "split", admission: { kind: "call" }, unavailable: true });
    }
  };

  beforeEach(() => {
    clock = 0;
    breakers = PiiRedactionModelBreakersService.create({ now: () => clock });
  });

  describe("when seven calls in a row fail and the next one answers", () => {
    /** @scenario "The split breaker opens after eight failed calls in a row, not after one slow call" */
    it("stays closed and counts from zero again", () => {
      fail(7);
      breakers.settle({ kind: "split", admission: { kind: "call" }, unavailable: false });
      fail(7);

      expect(breakers.admit("split")).toEqual({ kind: "call" });
    });
  });

  describe("when eight calls in a row fail", () => {
    /** @scenario "The split breaker opens after eight failed calls in a row, not after one slow call" */
    it("opens for two minutes, which calls already in flight do not prolong", () => {
      fail(8);
      expect(breakers.admit("split")).toBe("refused");

      clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1;
      fail(1);
      expect(breakers.admit("split")).toBe("refused");
      clock += 1;

      expect(breakers.admit("split")).toMatchObject({ kind: "probe" });
    });

    /** @scenario "The split breaker opens after eight failed calls in a row, not after one slow call" */
    it("stays open for two more minutes when its probe fails", () => {
      fail(8);
      clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS;
      const probe = breakers.admit("split");
      if (probe === "refused") throw new Error("expected a probe");

      clock += 50_000;
      breakers.settle({ kind: "split", admission: probe, unavailable: true });

      clock += PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1;
      expect(breakers.admit("split")).toBe("refused");
      clock += 1;
      expect(breakers.admit("split")).toMatchObject({ kind: "probe" });
    });
  });
});
