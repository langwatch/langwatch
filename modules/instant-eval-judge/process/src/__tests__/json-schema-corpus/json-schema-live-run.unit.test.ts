/**
 * The live run, driven with fakes only: nothing here reaches a network, a key or a real price.
 * Every refusal must send zero requests, and a run stops before a call that could pass its cap.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { instantEvalJudgeRoutePricingSchema } from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { syntheticRouteTable } from "../support/instant-eval-judge-route.test-fakes.ts";
import { FAKE_UPSTREAMS, installReply, type UpstreamLog } from "./fake-upstreams.ts";
import { HAND_MADE_FITS } from "./hand-made-fits.fixtures.ts";
import {
  LIVE_CEILING_USD,
  type LiveCall,
  type LiveSendResult,
  planLiveCalls,
  readLiveSwitches,
  runLiveCalls,
  startLiveRun,
} from "./live-run.ts";
import { TOOL } from "./run-constants.ts";

const TABLE = JSON.parse(JSON.stringify(syntheticRouteTable())) as ReturnType<
  typeof syntheticRouteTable
>;

const PRICING = {
  version: "test",
  backends: {
    "decision-a": { usdPerMillionInputTokens: 0.1 },
    "decision-b": { usdPerMillionInputTokens: 0.042 },
    "llm-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.5 },
    "llm-b": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0.5 },
  },
};

const PARSED_PRICING = instantEvalJudgeRoutePricingSchema.parse(PRICING);

const KEYS = {
  JEV_API_KEY: "fake-jev-key-0001",
  INSTANT_EVAL_DECISIONS_API_KEY: "fake-decisions-key-0002",
  INSTANT_EVAL_ANTHROPIC_API_KEY: "fake-anthropic-key-0003",
  INSTANT_EVAL_OPENAI_API_KEY: "fake-openai-key-0004",
};

const FULL_ENV = {
  INSTANT_EVAL_JUDGE_ROUTES: JSON.stringify(TABLE),
  INSTANT_EVAL_JUDGE_PRICING: JSON.stringify(PRICING),
  ...KEYS,
};

const GOOD_ARGV = ["--live", "--max-usd", "2"];
const ONE_FIXTURE = HAND_MADE_FITS.filter((fixture) => fixture.id === "hand-made/one-boolean");

let agent: MockAgent;
let logs: UpstreamLog[];
let printed: string[];

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  logs = [];
  printed = [];
});

afterEach(async () => {
  await agent.close();
});

/** Every origin answers with a log, so a request that should not happen is seen. */
function watchEveryUpstream(): void {
  for (const fake of Object.values(FAKE_UPSTREAMS)) {
    const reply = { status: 500, body: { error: "nothing should be sent" } };
    logs.push(installReply({ agent, fake, reply }));
  }
}

const requests = (): number => logs.reduce((total, log) => total + log.bodies.length, 0);

async function start({
  argv = GOOD_ARGV,
  env = FULL_ENV,
}: {
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
} = {}): Promise<number> {
  return startLiveRun({
    argv,
    env,
    print: (line) => printed.push(line),
    corpus: ONE_FIXTURE,
    dispatcher: agent,
  });
}

describe("the live run refuses before it sends", () => {
  const { INSTANT_EVAL_JUDGE_ROUTES: _routes, ...withoutRoutes } = FULL_ENV;
  const { INSTANT_EVAL_JUDGE_PRICING: _pricing, ...withoutPricing } = FULL_ENV;
  const { INSTANT_EVAL_ANTHROPIC_API_KEY: _key, ...withoutOneKey } = FULL_ENV;
  const halfPriced = {
    ...FULL_ENV,
    INSTANT_EVAL_JUDGE_PRICING: JSON.stringify({
      version: "t",
      backends: { "llm-a": PRICING.backends["llm-a"] },
    }),
  };

  /** @scenario "The live run sends nothing without its switch, keys, prices and cap" */
  it.each([
    ["no switch", { argv: ["--max-usd", "2"] }],
    ["no cap", { argv: ["--live"] }],
    ["a cap of 0", { argv: ["--live", "--max-usd", "0"] }],
    ["a negative cap", { argv: ["--live", "--max-usd", "-1"] }],
    ["a cap of NaN", { argv: ["--live", "--max-usd", "NaN"] }],
    ["a cap of Infinity", { argv: ["--live", "--max-usd", "Infinity"] }],
    ["a cap past the ceiling", { argv: ["--live", `--max-usd=${LIVE_CEILING_USD + 0.01}`] }],
    ["a cap with no value", { argv: ["--live", "--max-usd="] }],
    ["a malformed cap", { argv: ["--live", "--max-usd=2=3"] }],
    ["a cap given twice", { argv: ["--live", "--max-usd", "1.5", "--max-usd", "5"] }],
    ["a cap in exponent form", { argv: ["--live", "--max-usd", "1e1"] }],
    ["no route table", { env: withoutRoutes }],
    ["no prices", { env: withoutPricing }],
    ["a backend with no price", { env: halfPriced }],
    ["a missing key", { env: withoutOneKey }],
    ["nothing set", { argv: [], env: {} }],
    ["a route table that is not JSON", { env: { ...FULL_ENV, INSTANT_EVAL_JUDGE_ROUTES: "{" } }],
  ])("sends nothing with %s", async (_name, input) => {
    watchEveryUpstream();
    const code = await start(input);
    expect(code).toBe(1);
    expect(printed.filter((line) => line.startsWith("live run refused:"))).toHaveLength(1);
    expect(requests()).toBe(0);
    const everything = printed.join("\n");
    for (const key of Object.values(KEYS)) expect(everything).not.toContain(key);
  });

  /** @scenario "The live run refuses to start in CI" */
  it.each(["true", "1", "false", ""])("sends nothing when CI is %j", async (ci) => {
    watchEveryUpstream();
    const code = await start({ env: { ...FULL_ENV, CI: ci } });
    expect(code).toBe(1);
    expect(printed).toEqual(["live run refused: CI is set: the live run never runs in CI"]);
    expect(requests()).toBe(0);
  });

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

describe("the cost of a run", () => {
  /** @scenario "The live run sends nothing when its worst case is over the cap" */
  it("prints the figures and sends nothing when the worst case is over the cap", async () => {
    watchEveryUpstream();
    const code = await start({ argv: ["--live", "--max-usd", "0.0001"] });
    expect(code).toBe(1);
    expect(printed[0]).toMatch(
      /^live run: 6 calls, expected cost: 0\.\d+ USD, worst case: 0\.\d+ USD, cap: 0\.0001 USD$/,
    );
    expect(printed[1]).toBe("live run refused: the worst case of the whole run is over the cap");
    expect(requests()).toBe(0);
  });

  it("plans a call per decision backend and two per LLM backend for a fitting schema", () => {
    const calls = planLiveCalls({ table: TABLE, pricing: PARSED_PRICING, corpus: ONE_FIXTURE });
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

  it("completes a run on fakes, within the cap, and prints no answer text", async () => {
    const {
      jev,
      decisions,
      anthropic_messages: anthropic,
      openai_responses: openai,
    } = FAKE_UPSTREAMS;
    const question = { id: "q", kind: "boolean", instructions: "x" } as const;
    const yes = { probability: 0.9 };
    const once = (fake: (typeof FAKE_UPSTREAMS)[keyof typeof FAKE_UPSTREAMS], body: unknown) =>
      agent
        .get(fake.origin)
        .intercept({ path: fake.path, method: "POST" })
        .reply(200, body as object);
    if (decisions.family !== "decision" || jev.family !== "decision") throw new Error("kinds");
    if (anthropic.family !== "llm" || openai.family !== "llm") throw new Error("kinds");
    once(decisions, decisions.answer({ question, decision: yes }).body);
    once(jev, jev.answer({ question, decision: yes }).body);
    for (const fake of [anthropic, openai]) {
      once(fake, fake.toolCall({ tool: TOOL, input: { ok: true } }).body);
      once(
        fake,
        fake.toolCall({ tool: "evaluation", input: { reasoning: "r", result: true } }).body,
      );
    }
    const code = await start();
    expect(code).toBe(0);
    const table = printed.filter((line) => line.includes(" | "));
    expect(table[0]).toBe("fixture | backend | role | conforms | same verdict | cost USD");
    expect(table).toHaveLength(7);
    expect(table.slice(1).every((line) => line.includes("| true |"))).toBe(true);
    expect(table.filter((line) => line.includes("| true | true |"))).toHaveLength(2);
    expect(printed.join("\n")).not.toContain("reasoning");
    const spent = Number(printed.at(-1)?.match(/spent: ([\d.]+) USD/)?.[1]);
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThan(2);
  });
});

describe("calls that go wrong", () => {
  const withoutUsage = (body: unknown): object => {
    const { usage: _usage, usageMetadata: _metadata, ...rest } = body as Record<string, unknown>;
    return rest;
  };

  it("charges the whole worst case for every call whose usage was not read", async () => {
    const {
      jev,
      decisions,
      anthropic_messages: anthropic,
      openai_responses: openai,
    } = FAKE_UPSTREAMS;
    const question = { id: "q", kind: "boolean", instructions: "x" } as const;
    const once = (fake: (typeof FAKE_UPSTREAMS)[keyof typeof FAKE_UPSTREAMS], body: unknown) =>
      agent
        .get(fake.origin)
        .intercept({ path: fake.path, method: "POST" })
        .reply(200, withoutUsage(body));
    if (decisions.family !== "decision" || jev.family !== "decision") throw new Error("kinds");
    if (anthropic.family !== "llm" || openai.family !== "llm") throw new Error("kinds");
    once(decisions, decisions.answer({ question, decision: { probability: 0.9 } }).body);
    once(jev, jev.answer({ question, decision: { probability: 0.9 } }).body);
    for (const fake of [anthropic, openai]) {
      once(fake, fake.toolCall({ tool: TOOL, input: { ok: true } }).body);
      once(
        fake,
        fake.toolCall({ tool: "evaluation", input: { reasoning: "r", result: true } }).body,
      );
    }
    expect(await start()).toBe(0);
    const worst = printed[0]?.match(/worst case: ([\d.]+) USD/)?.[1];
    const spent = printed.at(-1)?.match(/spent: ([\d.]+) USD/)?.[1];
    expect(Number(spent)).toBeGreaterThan(0);
    expect(Number(spent)).toBeCloseTo(Number(worst), 3);
  });

  it("records a refused call and carries on instead of losing the table", async () => {
    for (const fake of Object.values(FAKE_UPSTREAMS)) {
      logs.push(installReply({ agent, fake, reply: { status: 400, body: { error: "no" } } }));
    }
    expect(await start()).toBe(0);
    const table = printed.filter((line) => line.includes(" | "));
    expect(table).toHaveLength(7);
    expect(table.slice(1).every((line) => line.includes("| false |"))).toBe(true);
    expect(printed.at(-1)).toMatch(/^spent: [\d.]+ USD$/);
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
      pricing: PARSED_PRICING,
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
      pricing: PARSED_PRICING,
      send: async (one) => {
        sent.push(one.fixtureId);
        return { conforms: true, usage: { inputTokens: 1_000, outputTokens: 100 } };
      },
    });
    expect(sent).toEqual(["a", "b"]);
    expect(report.outcome).toBe("completed");
    expect(report.spentUsd).toBeLessThan(0.001);
  });
});
