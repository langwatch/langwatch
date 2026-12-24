/**
 * What a live run would cost and when it stops, worked out without a channel or a key.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { instantEvalJudgeRoutePricingSchema } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { syntheticRouteTable } from "../support/instant-eval-judge-route.test-fakes.ts";
import { HAND_MADE_FITS } from "./hand-made-fits.fixtures.ts";
import type { LiveCall, LiveSendResult } from "./live-call.ts";
import { runLiveCalls } from "./live-loop.ts";
import { planLiveCalls } from "./live-plan.ts";
import { LIVE_PRICING } from "./live-pricing.fixtures.ts";
import { readLiveSwitches } from "./live-switches.ts";

const PRICING = instantEvalJudgeRoutePricingSchema.parse(LIVE_PRICING);
const ONE_FIXTURE = HAND_MADE_FITS.filter((fixture) => fixture.id === "hand-made/one-boolean");

describe("the switches of a live run", () => {
  it("reads a good switch and a cap equal to the ceiling", () => {
    expect(readLiveSwitches({ argv: ["--live", "--max-usd=5"], env: {} })).toEqual({
      outcome: "ok",
      maxUsd: 5,
    });
    expect(readLiveSwitches({ argv: ["--live", "--max-usd", "0.25"], env: {} })).toEqual({
      outcome: "ok",
      maxUsd: 0.25,
    });
  });
});

describe("the plan of a live run", () => {
  it("plans a call per decision backend and two per LLM backend for a fitting schema", () => {
    const calls = planLiveCalls({
      table: syntheticRouteTable(),
      pricing: PRICING,
      corpus: ONE_FIXTURE,
    });
    expect(calls.map((call) => `${call.backend}:${call.role}`)).toEqual([
      "decision-a:direct",
      "decision-b:direct",
      "llm-a:schema",
      "llm-a:direct",
      "llm-b:schema",
      "llm-b:direct",
    ]);
    expect(calls.every((call) => call.worstNanoUsd >= call.expectedNanoUsd)).toBe(true);
    const jev = calls.find((call) => call.backend === "decision-b");
    const decisions = calls.find((call) => call.backend === "decision-a");
    expect(jev && decisions && jev.worstNanoUsd / jev.expectedNanoUsd).toBeGreaterThan(1);
  });
});

describe("the loop", () => {
  const call = (worstNanoUsd: number, id: string): LiveCall => ({
    fixtureId: id,
    backend: "llm-a",
    kind: "anthropic_messages",
    role: "schema",
    expectedNanoUsd: 1,
    worstNanoUsd,
  });
  const noUsage: LiveSendResult = { conforms: true };

  /** @scenario "The live run stops before a call that could pass the cap" */
  it("stops before a call whose worst case would pass the cap, charging an unread call in full", async () => {
    const sent: string[] = [];
    const report = await runLiveCalls({
      calls: [call(600_000_000, "a"), call(600_000_000, "b"), call(1, "c")],
      capUsd: 1,
      pricing: PRICING,
      send: async (one) => {
        sent.push(one.fixtureId);
        return noUsage;
      },
    });
    expect(sent).toEqual(["a"]);
    expect(report.outcome).toBe("stopped");
    expect(report.outcome === "stopped" && report.before.fixtureId).toBe("b");
    expect(report.spentUsd).toBeCloseTo(0.6, 9);
  });

  it("keeps going while what was read leaves room, and charges what was reported", async () => {
    const sent: string[] = [];
    const report = await runLiveCalls({
      calls: [call(600_000_000, "a"), call(600_000_000, "b")],
      capUsd: 1,
      pricing: PRICING,
      send: async (one) => {
        sent.push(one.fixtureId);
        return { conforms: true, usage: { inputTokens: 1_000, outputTokens: 100 } };
      },
    });
    expect(sent).toEqual(["a", "b"]);
    expect(report.outcome).toBe("completed");
    expect(report.spentUsd).toBeLessThan(0.001);
  });

  /** @scenario "The live run charges the worst case when a priced count was not read" */
  it.each([
    ["no usage", {}, 600_000_000],
    ["no input count", { usage: { inputTokens: 0, outputTokens: 100 } }, 600_000_000],
    ["no output count", { usage: { inputTokens: 1_000 } }, 600_000_000],
    ["both counts", { usage: { inputTokens: 1_000, outputTokens: 100 } }, 150_000],
  ])("charges what it must with %s", async (_name, read, nanoUsd) => {
    const report = await runLiveCalls({
      calls: [call(600_000_000, "a")],
      capUsd: 1,
      pricing: PRICING,
      send: async () => ({ conforms: true, ...read }),
    });
    expect(report.spentUsd).toBeCloseTo(nanoUsd / 1e9, 9);
  });

  it("charges the input alone when the backend has no output price", async () => {
    const report = await runLiveCalls({
      calls: [{ ...call(600_000_000, "a"), backend: "decision-a", kind: "decisions" }],
      capUsd: 1,
      pricing: PRICING,
      send: async () => ({ conforms: true, usage: { inputTokens: 1_000 } }),
    });
    expect(report.spentUsd).toBeCloseTo(0.0001, 9);
  });

  it("charges the worst case when only the long-context rate prices the output", async () => {
    const base = { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 };
    const longContext = { ...base, aboveInputTokens: 500, usdPerMillionOutputTokens: 1 };
    const report = await runLiveCalls({
      calls: [call(600_000_000, "a")],
      capUsd: 1,
      pricing: { version: "t", backends: { "llm-a": { ...base, longContext } } },
      send: async () => ({ conforms: true, usage: { inputTokens: 1_000 } }),
    });
    expect(report.spentUsd).toBeCloseTo(0.6, 9);
  });
});
