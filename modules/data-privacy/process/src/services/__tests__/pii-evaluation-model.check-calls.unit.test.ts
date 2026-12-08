/**
 * @vitest-environment node
 * An evaluator check's pieces on the PII model beside trace redaction and other checks (ADR-213):
 * sent at once, on slots and under a breaker of their own, and merged into one answer.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import type { PiiEvaluationOnModel } from "@langwatch/data-privacy-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_TIMEOUT_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { flush, presidioAnswer, setup } from "./pii-redaction-model.split-setup.fixture.ts";
import { type FakeTurn, filler, type PlantedValue } from "./pii-redaction-split.fixture.ts";

/** What a piece of 1,000 characters takes on the real model, about. */
const PIECE_MS = 2_100;

const person = (value: string): PlantedValue => ({ value, entity: "PERSON", score: 0.9 });
const email = (value: string): PlantedValue => ({ value, entity: "EMAIL_ADDRESS", score: 1 });

/** An answered check's findings as the characters they stand on. */
function foundIn({ text, answer }: { text: string; answer: PiiEvaluationOnModel }): string[] {
  if (answer.kind !== "answered") throw new Error(`the check failed as ${answer.reason}`);
  return answer.findings.map(({ start, end }) => text.slice(start, end));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given a guardrail check of 8,000 characters", () => {
  const text = filler(8_000);

  describe("when nothing else runs", () => {
    /** @scenario "The pieces of a check run at the same time" */
    it("answers after the time of one piece", async () => {
      const process = setup({ checkTurnOf: () => ({ slowMs: PIECE_MS }) });

      const checking = process.evaluate(text);
      await flush();
      expect(process.checkModel.inFlight()).toBe(10);
      await vi.advanceTimersByTimeAsync(PIECE_MS);

      expect((await checking).kind).toBe("answered");
      expect(process.checkModel.calls).toHaveLength(10);
      expect(process.contexts.every((context) => context === "check")).toBe(true);
    });
  });

  describe("when a long span holds every split slot of trace redaction", () => {
    /** @scenario "A guardrail is answered while every slot of trace redaction is taken" */
    it("answers while the span's calls still run", async () => {
      const process = setup({ splitTurnOf: () => "hold" });
      process.presidio.answerWith(presidioAnswer(1));
      const clearing = process.clear([filler(40_000)]);
      await flush();
      const heldSlots = process.splitModel.inFlight();

      const answer = await process.evaluate(text);

      expect(answer.kind).toBe("answered");
      expect(heldSlots).toBe(2);
      expect(process.splitModel.inFlight()).toBe(heldSlots);
      expect(process.splitModel.calls).toHaveLength(heldSlots);
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      await clearing;
    });
  });

  describe("when a check of 300,000 characters is running", () => {
    /** @scenario "A very long check leaves slots for a short one" */
    it("answers after the time of one piece, beside the ten calls of the long one", async () => {
      const process = setup({ checkTurnOf: () => ({ slowMs: PIECE_MS }) });
      const long = process.evaluate(filler(300_000));
      await flush();
      expect(process.checkModel.inFlight()).toBe(10);

      const short = process.evaluate(text);
      await flush();
      expect(process.checkModel.inFlight()).toBe(20);
      await vi.advanceTimersByTimeAsync(PIECE_MS);

      expect((await short).kind).toBe("answered");
      expect(process.checkModel.maxInFlight()).toBe(20);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect((await long).kind).toBe("answered");
    });
  });

  describe("when more checks run than there are slots for", () => {
    /** @scenario "A very long check leaves slots for a short one" */
    it("runs 40 calls at once and answers the fifth check after the first ones", async () => {
      const process = setup({ checkTurnOf: () => ({ slowMs: PIECE_MS }) });

      const checks = Array.from({ length: 5 }, () => process.evaluate(text));
      await vi.advanceTimersByTimeAsync(2 * PIECE_MS);

      expect((await Promise.all(checks)).map(({ kind }) => kind)).toEqual(
        checks.map(() => "answered"),
      );
      expect(process.checkModel.maxInFlight()).toBe(MODEL_CALL_RULES.check.slots);
    });
  });

  describe("when many callers stop waiting before the model answers", () => {
    /** @scenario "Checks their callers stopped give their slots back within seconds" */
    it.each([800, 15_000])("after %i ms, answers the next check 5 s later", async (stopsAtMs) => {
      let turn: FakeTurn = "hold";
      const process = setup({ checkTurnOf: () => turn });
      const stopped = new AbortController();
      const checks = Array.from({ length: 4 }, () =>
        process.evaluate(text, { signal: stopped.signal }),
      );
      await vi.advanceTimersByTimeAsync(stopsAtMs);
      stopped.abort();
      expect(await Promise.all(checks)).toEqual(
        checks.map(() => ({ kind: "failed", reason: "timeout" })),
      );

      turn = "answer";
      const next = process.evaluate(text);
      await vi.advanceTimersByTimeAsync(5_000 - 1);
      expect(process.checkModel.calls).toHaveLength(40);
      await vi.advanceTimersByTimeAsync(1);

      expect((await next).kind).toBe("answered");
    });
  });

  describe("when one piece fails twice", () => {
    /** @scenario "A check fails as a whole when one of its pieces fails twice" */
    it("fails the check, bills nothing and never asks Presidio", async () => {
      const marked = `${filler(4_500)} zebra ${filler(3_400, 5_000)}`;
      const process = setup({
        checkTurnOf: (texts) => (texts.join("").includes("zebra") ? "refuse" : "answer"),
      });

      const answer = await process.evaluate(marked);

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      expect(process.checkModel.calls.flat().filter((t) => t.includes("zebra"))).toHaveLength(2);
      expect(process.priced).toEqual([]);
      expect(process.presidioCalls()).toEqual([]);
    });
  });
});

describe("given the breakers of checks and of trace redaction", () => {
  const text = filler(8_000);

  describe("when the model throttles every piece of a long span", () => {
    /** @scenario "Failing long spans do not fail a check, nor failing checks a span" */
    it("still answers a check", async () => {
      const process = setup({ splitTurnOf: () => "throttle" });
      process.presidio.answerWith(presidioAnswer(1));
      const clearing = process.clear([filler(40_000)]);
      // Two pieces at a time, so the eighth throttle comes after 7 to 14 s of jittered waits.
      const { failuresToOpen, coolDownMs } = MODEL_CALL_RULES.split;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(process.splitModel.calls).toHaveLength(failuresToOpen);
      // No call in 40 s, longer than any wait for a full model: the split breaker is open.
      await vi.advanceTimersByTimeAsync(40_000);
      expect(process.splitModel.calls).toHaveLength(failuresToOpen);

      expect((await process.evaluate(text)).kind).toBe("answered");

      // The cool-down ends and one call asks the model again.
      await vi.advanceTimersByTimeAsync(coolDownMs / 2);
      expect(process.splitModel.calls).toHaveLength(failuresToOpen + 1);
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      await clearing;
    });
  });

  describe("when every piece of a check times out", () => {
    /** @scenario "Failing long spans do not fail a check, nor failing checks a span" */
    it("fails the next cut check as breaker_open, and still clears a long span and a short check", async () => {
      const process = setup({ checkTurnOf: () => "hold" });

      const checking = process.evaluate(text);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
      expect(await checking).toEqual({ kind: "failed", reason: "timeout" });
      expect(await process.evaluate(text)).toEqual({ kind: "failed", reason: "breaker_open" });

      await process.clear([filler(9_000)]);
      expect(process.fallbacks).toEqual([]);
      expect(process.presidioCalls()).toEqual([]);
      expect((await process.evaluate(filler(1_000))).kind).toBe("answered");
    });
  });
});

describe("given a check with values around its cuts", () => {
  /** @scenario "A value across a cut is whole in one piece of a check" */
  it("finds a name and an address once each, wherever the cut falls", async () => {
    const name = "Maria van der Berg";
    const address = "742 Evergreen Terrace, Springfield";
    const process = setup({
      planted: [person(name), { value: address, entity: "LOCATION", score: 0.9 }],
    });

    for (let before = 920; before <= 1_000; before += 4) {
      const text = `${filler(before)}. ${name}, ${address}. ${filler(1_500, 5_000)}`;
      const answer = await process.evaluate(text);

      expect(foundIn({ text, answer })).toEqual([name, address]);
    }
  });

  /** @scenario "A name found in one piece of a check is found in its other pieces" */
  it("finds a first name in a later piece that only an earlier one shows to be a name", async () => {
    const process = setup({ planted: [person("Ana Silva")] });
    const text = `Ana Silva wrote. ${filler(3_000)}. Then Ana left.`;

    const answer = await process.evaluate(text);

    expect(foundIn({ text, answer })).toEqual(["Ana Silva", "Ana"]);
    expect(answer).toMatchObject({
      anonymized: `<PERSON> wrote. ${filler(3_000)}. Then <PERSON> left.`,
    });
  });
});

describe("given a check of a JSON text with escaped characters", () => {
  const values = Array.from(
    { length: 24 },
    (_, i) => `person${String.fromCharCode(97 + i)}@example.com`,
  );
  const messages = values.map((value, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `Contact:\n${value}\r\n\tsaid "café \\ bar" \u{1F600} ${filler(90, i * 100)}`,
  }));

  /** @scenario "A JSON text with escaped characters fails a check as it did in one call" */
  it.each([
    ["compact", JSON.stringify(messages)],
    ["indented", JSON.stringify(messages, null, 2)],
    ["JSON inside JSON", JSON.stringify({ arguments: JSON.stringify(messages) })],
    ["without a space", JSON.stringify(messages).replaceAll(" ", "")],
  ])("finds every value of a %s text and masks it in place", async (_what, text) => {
    expect(text.length).toBeGreaterThan(1_000);
    const process = setup({ planted: values.map(email) });

    const answer = await process.evaluate(text);

    expect(answer.kind).toBe("answered");
    if (answer.kind !== "answered") return;
    const codePoints = Array.from(text);
    expect(answer.findings.map(({ start, end }) => codePoints.slice(start, end).join(""))).toEqual(
      values,
    );
    const expected = values.reduce((masked, v) => masked.replace(v, "<EMAIL_ADDRESS>"), text);
    expect(answer.anonymized).toBe(expected);
    expect(() => JSON.parse(answer.anonymized ?? "")).not.toThrow();
  });

  /** @scenario "A JSON text with escaped characters fails a check as it did in one call" */
  it("keeps a finding of a piece that reads as JSON on its own, over that piece", async () => {
    // The first piece is one JSON string, which the model unfolds, so its offsets are not ours.
    const head = JSON.stringify(`Contact:\n${values[0]} ${filler(700)}`);
    const text = `${head} ${"x".repeat(1_500)}`;
    const process = setup({ planted: values.map(email) });

    const answer = await process.evaluate(text);

    expect(answer).toEqual({
      kind: "answered",
      findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 0, end: head.length }],
      anonymized: undefined,
    });
  });
});
