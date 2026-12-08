/**
 * The PII model's breakers: opened by calls that found it unavailable, closed only by the probe of
 * the cool-down they are in.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { MODEL_CALL_RULES, SINGLE_CALL_RULES } from "../../rules/pii-redaction-model.rules.ts";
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
    clock += MODEL_CALL_RULES.split.coolDownMs;
  });

  describe("when the older probe answers", () => {
    /** @scenario "An old probe's answer does not close a breaker opened after it" */
    it("keeps the breaker open until its own window's probe answers", () => {
      const older = admitted();
      breakers.open("split");

      breakers.settle({ kind: "split", admission: older, unavailable: false });
      expect(breakers.admit("split")).toBe("refused");

      clock += MODEL_CALL_RULES.split.coolDownMs;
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

describe("given many single calls in flight when the model stops answering in time", () => {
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
      const timedOut = () => {
        attempts++;
        return new Promise<{ kind: "failed"; verdict: "unavailable" }>((settle) =>
          failures.push(() => settle({ kind: "failed", verdict: "unavailable" })),
        );
      };

      const calls = Array.from({ length: 50 }, () => {
        const admission = breakers.admit("single");
        if (admission === "refused") throw new Error("expected the call to be admitted");
        return retry.run({
          kind: "single",
          admission,
          rules: SINGLE_CALL_RULES.redaction,
          attempt: timedOut,
        });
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

describe("given a single call that timed out being retried as its breaker's probe", () => {
  describe("when a call sent before the breaker opened fails and the retry is then answered", () => {
    /** @scenario "A call that fails during the retry does not keep the breaker open" */
    it("closes the breaker", () => {
      const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });
      const failed = { kind: "single", admission: { kind: "call" }, unavailable: true } as const;
      for (let call = 1; call < MODEL_CALL_RULES.single.failuresToOpen; call++) {
        breakers.settle(failed);
      }
      const retry = breakers.settleForRetry(failed);
      if (retry === "refused") throw new Error("expected a retry");

      expect(breakers.settleForRetry(failed)).toBe("refused");
      breakers.settle({ kind: "single", admission: retry, unavailable: false });

      expect(breakers.admit("single")).toEqual({ kind: "call" });
    });
  });
});

describe("given an evaluator check whose caller waits", () => {
  describe("when the try after a cool-down is throttled and the caller then stops", () => {
    /** @scenario "Throttles never open the breakers of checks" */
    it("leaves the probe to the next call and does not take it again", async () => {
      let clock = 0;
      const breakers = PiiRedactionModelBreakersService.create({ now: () => clock });
      const retry = PiiRedactionModelRetryService.create({
        breakers,
        metrics: { modelPressure: () => undefined },
      });
      breakers.open("single");
      clock += MODEL_CALL_RULES.single.coolDownMs;
      const probe = breakers.admit("single");
      if (probe === "refused") throw new Error("expected a probe");
      const caller = new AbortController();

      const { retried } = await retry.run({
        kind: "single",
        admission: probe,
        rules: SINGLE_CALL_RULES.evaluation,
        signal: caller.signal,
        attempt: async () => {
          setTimeout(() => caller.abort(), 0);
          return { kind: "failed", verdict: "throttled" };
        },
      });

      expect(retried).toBe(false);
      expect(breakers.admit("single")).toMatchObject({ kind: "probe" });
      expect(breakers.admit("single")).toBe("refused");
    });
  });
});

describe("given a closed single-call breaker", () => {
  const timedOut = { kind: "single", admission: { kind: "call" }, unavailable: true } as const;

  describe("when one or two single calls in a row time out and the next one answers", () => {
    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("stays closed, retries neither and counts from zero again", () => {
      const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });

      expect(breakers.settleForRetry(timedOut)).toBe("refused");
      breakers.settle(timedOut);
      breakers.settle({ ...timedOut, unavailable: false });
      breakers.settle(timedOut);
      expect(breakers.settleForRetry(timedOut)).toBe("refused");

      expect(breakers.admit("single")).toEqual({ kind: "call" });
    });
  });

  describe("when a refusal in time comes between the timeouts", () => {
    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("counts it as an answer, so the next two timeouts do not open the breaker", () => {
      const breakers = PiiRedactionModelBreakersService.create({ now: () => 0 });

      expect(breakers.settleForRetry(timedOut)).toBe("refused");
      expect(breakers.settleForRetry({ ...timedOut, unavailable: false })).toEqual({
        kind: "call",
      });
      expect(breakers.settleForRetry(timedOut)).toBe("refused");
      expect(breakers.settleForRetry(timedOut)).toBe("refused");

      expect(breakers.admit("single")).toEqual({ kind: "call" });
    });
  });

  describe("when three single calls in a row time out", () => {
    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("opens on the third, whose retry is the cool-down's probe, for one minute", () => {
      let clock = 0;
      const breakers = PiiRedactionModelBreakersService.create({ now: () => clock });

      breakers.settle(timedOut);
      breakers.settle(timedOut);
      expect(breakers.settleForRetry(timedOut)).toMatchObject({ kind: "probe" });
      expect(breakers.admit("single")).toBe("refused");

      clock += MODEL_CALL_RULES.single.coolDownMs - 1;
      expect(breakers.admit("single")).toBe("refused");
      clock += 1;
      expect(breakers.admit("single")).toMatchObject({ kind: "probe" });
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
    it("opens for one minute, which calls already in flight do not prolong", () => {
      fail(8);
      expect(breakers.admit("split")).toBe("refused");

      clock += MODEL_CALL_RULES.split.coolDownMs - 1;
      fail(1);
      expect(breakers.admit("split")).toBe("refused");
      clock += 1;

      expect(breakers.admit("split")).toMatchObject({ kind: "probe" });
    });

    /** @scenario "The split breaker opens after eight failed calls in a row, not after one slow call" */
    it("stays open for one more minute when its probe fails", () => {
      fail(8);
      clock += MODEL_CALL_RULES.split.coolDownMs;
      const probe = breakers.admit("split");
      if (probe === "refused") throw new Error("expected a probe");

      clock += 50_000;
      breakers.settle({ kind: "split", admission: probe, unavailable: true });

      clock += MODEL_CALL_RULES.split.coolDownMs - 1;
      expect(breakers.admit("split")).toBe("refused");
      clock += 1;
      expect(breakers.admit("split")).toMatchObject({ kind: "probe" });
    });
  });
});

describe("given the one call that tries the model again after a cool-down", () => {
  let clock: number;
  let breakers: PiiRedactionModelBreakersService;

  const probeOf = (): BreakerAdmission => {
    const admission = breakers.admit("single");
    if (admission === "refused") throw new Error("expected a probe");
    return admission;
  };
  const retry = () =>
    PiiRedactionModelRetryService.create({
      breakers,
      metrics: { modelPressure: () => undefined },
    });

  beforeEach(() => {
    clock = 0;
    breakers = PiiRedactionModelBreakersService.create({ now: () => clock });
    breakers.open("single");
    clock += MODEL_CALL_RULES.single.coolDownMs;
  });

  describe("when its caller stops it", () => {
    /** @scenario "A probe its caller's deadline ends lets the next call try the model at once" */
    it("lets the next call try alone, without closing the breaker", async () => {
      await retry().run({
        kind: "single",
        rules: SINGLE_CALL_RULES.evaluation,
        admission: probeOf(),
        attempt: async () => ({ kind: "failed", verdict: "unblamed" }),
      });

      expect(breakers.admit("single")).toMatchObject({ kind: "probe" });
      expect(breakers.admit("single")).toBe("refused");
    });

    /** @scenario "A probe its caller's deadline ends lets the next call try the model at once" */
    it("wakes a call that waits for the breaker", async () => {
      const probe = probeOf();
      const waiting = breakers.waitToAsk({
        kind: "single",
        signal: new AbortController().signal,
      });

      breakers.release({ kind: "single", admission: probe });

      await expect(waiting).resolves.toBeUndefined();
    });
  });

  describe("when the model answers it after its caller's deadline", () => {
    /** @scenario "A probe the model answers after the caller's deadline closes the breaker" */
    it("closes the breaker without a second try", async () => {
      let attempts = 0;

      const { result, retried } = await retry().run({
        kind: "single",
        rules: SINGLE_CALL_RULES.evaluation,
        admission: probeOf(),
        attempt: async () => {
          attempts += 1;
          return { kind: "failed" as const, verdict: "late" as const };
        },
      });

      expect({ kind: result.kind, retried, attempts }).toEqual({
        kind: "failed",
        retried: false,
        attempts: 1,
      });
      expect(breakers.admit("single")).not.toMatchObject({ kind: "probe" });
      expect(breakers.admit("single")).not.toBe("refused");
    });
  });

  describe("when its caller stops it after the breaker opened again", () => {
    /** @scenario "A probe its caller's deadline ends lets the next call try the model at once" */
    it("leaves the newer cool-down and its probe alone", () => {
      const older = probeOf();
      clock += MODEL_CALL_RULES.single.coolDownMs;
      probeOf();

      breakers.release({ kind: "single", admission: older });

      expect(breakers.admit("single")).toBe("refused");
    });
  });

  describe("when a call that timed out is stopped by its caller on its retry", () => {
    /** @scenario "A retry its caller's deadline ends keeps the cool-down its own timeout opened" */
    it("keeps the cool-down the timeout opened", async () => {
      breakers.settle({ kind: "single", admission: probeOf(), unavailable: false });
      for (let call = 1; call < MODEL_CALL_RULES.single.failuresToOpen; call++) {
        breakers.settle({ kind: "single", admission: { kind: "call" }, unavailable: true });
      }
      const verdicts = ["unavailable", "unblamed"] as const;
      let attempts = 0;

      await retry().run({
        kind: "single",
        rules: SINGLE_CALL_RULES.evaluation,
        admission: probeOf(),
        attempt: async () => ({ kind: "failed", verdict: verdicts[attempts++] ?? "unblamed" }),
      });

      expect(attempts).toBe(2);
      expect(breakers.admit("single")).toBe("refused");
    });
  });
});
