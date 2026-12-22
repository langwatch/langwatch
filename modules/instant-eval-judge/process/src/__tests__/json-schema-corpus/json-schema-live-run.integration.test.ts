/**
 * The live run, driven with fakes only: nothing here reaches a network, a key or a real price.
 * Every refusal must send zero requests, and a run stops before a call that could pass its cap.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { syntheticRouteTable } from "../support/instant-eval-judge-route.test-fakes.ts";
import { FAKE_GATEWAY, FAKE_UPSTREAMS, installReply, type UpstreamLog } from "./fake-upstreams.ts";
import { HAND_MADE_FITS } from "./hand-made-fits.fixtures.ts";
import { LIVE_PRICING } from "./live-pricing.fixtures.ts";
import { startLiveRun } from "./live-run.ts";
import { LIVE_CEILING_USD, TOOL } from "./run-constants.ts";

const TABLE = JSON.parse(JSON.stringify(syntheticRouteTable())) as ReturnType<
  typeof syntheticRouteTable
>;

const KEYS = {
  JEV_API_KEY: "fake-jev-key-0001",
  INSTANT_EVAL_DECISIONS_API_KEY: "fake-decisions-key-0002",
  INSTANT_EVAL_GATEWAY_API_KEY: "fake-gateway-key-0003",
  INSTANT_EVAL_OPENAI_API_KEY: "fake-openai-key-0004",
};

const FULL_ENV = {
  INSTANT_EVAL_GATEWAY_BASE_URL: FAKE_GATEWAY,
  INSTANT_EVAL_JUDGE_ROUTES: JSON.stringify(TABLE),
  INSTANT_EVAL_JUDGE_PRICING: JSON.stringify(LIVE_PRICING),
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
  const { INSTANT_EVAL_GATEWAY_API_KEY: _key, ...withoutOneKey } = FULL_ENV;
  const { INSTANT_EVAL_GATEWAY_BASE_URL: _gateway, ...withoutGateway } = FULL_ENV;
  const halfPriced = {
    ...FULL_ENV,
    INSTANT_EVAL_JUDGE_PRICING: JSON.stringify({
      version: "t",
      backends: { "llm-a": LIVE_PRICING.backends["llm-a"] },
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
    ["an Anthropic backend and no gateway", { env: withoutGateway }],
    [
      "a gateway over http",
      { env: { ...FULL_ENV, INSTANT_EVAL_GATEWAY_BASE_URL: "http://gateway.example.com" } },
    ],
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

  it("completes a run on fakes, within the cap, and prints no answer text", async () => {
    const {
      jev,
      decisions,
      anthropic_messages: anthropic,
      openai_responses: openai,
    } = FAKE_UPSTREAMS;
    const question = { id: "q", kind: "boolean", instructions: "x" } as const;
    const yes = { probability: 0.9 };
    const gatewayKey = { "x-api-key": KEYS.INSTANT_EVAL_GATEWAY_API_KEY };
    const once = (fake: (typeof FAKE_UPSTREAMS)[keyof typeof FAKE_UPSTREAMS], body: unknown) =>
      agent
        .get(fake.origin)
        .intercept({
          path: fake.path,
          method: "POST",
          ...(fake.origin === FAKE_GATEWAY ? { headers: gatewayKey } : {}),
        })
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

  /** @scenario "The live run charges the worst case when a priced count was not read" */
  it("charges a call that reported input tokens alone more than one that reported both", async () => {
    const spentWith = async (usage: object) => {
      await agent.close();
      agent = new MockAgent();
      agent.disableNetConnect();
      printed = [];
      for (const fake of Object.values(FAKE_UPSTREAMS)) {
        const body = fake.family === "llm" ? { output: [], content: [], usage } : {};
        installReply({ agent, fake, reply: { status: 200, body } });
      }
      await start();
      return Number(printed.at(-1)?.match(/spent: ([\d.]+) USD/)?.[1]);
    };
    const worst = Number((await spentWith({}), printed[0]?.match(/worst case: ([\d.]+) USD/)?.[1]));
    expect(await spentWith({ input_tokens: 100 })).toBeCloseTo(worst, 3);
    expect(await spentWith({ input_tokens: 100, output_tokens: 10 })).toBeLessThan(worst / 2);
  });

  it("charges a decision its worst case when its priced output was not reported", async () => {
    const costWith = async (usage: object) => {
      await agent.close();
      agent = new MockAgent();
      agent.disableNetConnect();
      printed = [];
      const { decisions } = FAKE_UPSTREAMS;
      const answers = [{ type: "predicate", name: "q", probability: 0.9 }];
      installReply({ agent, fake: decisions, reply: { status: 200, body: { answers, usage } } });
      const backends = {
        ...LIVE_PRICING.backends,
        "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 50 },
      };
      const prices = JSON.stringify({ version: "t", backends });
      await start({ env: { ...FULL_ENV, INSTANT_EVAL_JUDGE_PRICING: prices } });
      const row = printed.find((line) => line.includes("| decision-a |"));
      return Number(row?.split(" | ").at(-1));
    };
    expect(await costWith({ input_tokens: 100 })).toBeGreaterThan(0.19);
    expect(await costWith({ input_tokens: 100, output_tokens: 10 })).toBeCloseTo(0.00051, 6);
  });
});
