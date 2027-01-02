/**
 * The search bar's own gateway key: its budget stops searches alone, and the checks' key is never
 * used in its place. Judged through the module and its live channels, over a stand-in gateway.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import type {
  InstantEvalJudgeRoutePricing,
  InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";
import { ResourceScope } from "@langwatch/process";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import {
  choiceOf,
  SYNTHETIC_KINDS,
  syntheticRouteTable,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { HttpInstantEvalGatewayLegs } from "../../channels/http/http.instant-eval-gateway-legs.channel.ts";
import { HttpInstantEvalJudgeChannels } from "../../channels/http/http.instant-eval-judge.channels.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const GATEWAY = "https://gateway.example.com";
const CHECKS_KEY = "vk-checks";
const SEARCH_KEY = "vk-search";
const BOTH_KEYS = {
  INSTANT_EVAL_GATEWAY_API_KEY: CHECKS_KEY,
  INSTANT_EVAL_SEARCH_GATEWAY_API_KEY: SEARCH_KEY,
};

const price = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 };
const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "decision-a": price,
    "decision-b": price,
    "llm-a": price,
    "llm-b": price,
    jev: price,
  },
};
const TABLE = syntheticRouteTable({
  backends: { "decision-b": { kind: "decisions", model: "decision-model-b" } },
  kinds: SYNTHETIC_KINDS,
});

let agent: MockAgent;
let previous: Dispatcher;

beforeEach(() => {
  previous = getGlobalDispatcher();
  agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
});

afterEach(async () => {
  setGlobalDispatcher(previous);
  await agent.close();
});

/** A gateway that answers every key but the spent ones, listing the key each call came with. */
function gatewayAnswering({ spent = [] }: { spent?: readonly string[] } = {}): string[] {
  const keys: string[] = [];
  agent
    .get(GATEWAY)
    .intercept({ path: () => true, method: "POST" })
    .reply<object>((options) => {
      const headers = options.headers as Record<string, string>;
      const key = (headers.authorization ?? "").replace("Bearer ", "");
      keys.push(key);
      if (spent.includes(key)) {
        return { statusCode: 402, data: { error: { type: "budget_exceeded" } } };
      }
      const probabilities = [
        { value: "filter", probability: 0.99 },
        { value: "free_text", probability: 0.01 },
      ];
      const answer = { type: "choice", name: "route", choice: "filter", confidence: 0.99 };
      return {
        statusCode: 200,
        data: {
          answers: [{ ...answer, probabilities }],
          usage: { input_tokens: 9, output_tokens: 0 },
        },
      };
    })
    .persist();
  return keys;
}

async function started({
  environment,
  table = TABLE,
  unstructured = [],
  classifier,
}: {
  environment: Record<string, string>;
  table?: InstantEvalJudgeRouteTable;
  unstructured?: readonly string[];
  /** Stands in for the hosted classifier, whose live channel holds its own socket. */
  classifier?: MemoryInstantEvalClassifierChannel;
}) {
  const config = {
    classifierBaseUrl: undefined,
    classifierModel: undefined,
    gatewayBaseUrl: GATEWAY,
    globalTokensPerSecond: 300_000,
    tenantTokensPerSecond: 150_000,
    judgeRoutes: table,
    judgeRoutePricing: PRICING,
    openAiBaseUrl: undefined,
    isSaas: true,
    nodeEnvironment: "production",
  };
  const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  const findVirtualKeyBySecret = async (secret: string) => ({
    config: { traceContent: unstructured.includes(secret) ? "content" : "structural" },
    revokedAt: null,
  });
  const spend = Object.assign(MemoryInstantEvalProviderSpendChannel.create(), {
    findVirtualKeyBySecret,
  });
  const live = await HttpInstantEvalJudgeChannels.create({
    config,
    secrets,
    bound: { spend, flags: MemoryInstantEvalHostedSwitchesChannel.create() },
  });
  const resources = new ResourceScope();
  const app = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: {
      ...MemoryInstantEvalJudgeRepositories.create(),
      projects: MemoryInstantEvalJudgeProjectRepository.create({
        rows: new Map([["project-1", { organizationId: "organization-1" }]]),
      }),
    },
    channels: { ...live, classifier },
    config,
    resources,
    secrets,
  });
  for (const service of resources.sealServices()) await service.start();
  const call = {
    projectId: "project-1",
    text: "Typed sentence: frustrated users",
    questions: [choiceOf("route", "Which route", ["filter", "free_text"])],
  };
  return {
    secrets,
    config,
    spend,
    search: () => app.classify({ ...call, isSmartSearch: true }),
    check: () => app.classify(call),
  };
}

const ANSWERED = { verdicts: [{ questionId: "route", label: "filter" }] };

describe("given a gateway key for the checks and one for the search bar", () => {
  describe("when both are within their budgets", () => {
    /** @scenario "Search bar sentences go on their own gateway key" */
    it("sends a sentence on the search key and a check on the checks' key", async () => {
      const keys = gatewayAnswering();
      const judge = await started({ environment: BOTH_KEYS });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect([...new Set(keys)]).toEqual([SEARCH_KEY]);

      keys.length = 0;
      await expect(judge.check()).resolves.toMatchObject(ANSWERED);
      expect([...new Set(keys)]).toEqual([CHECKS_KEY]);
    });
  });

  describe("when the search key's budget is spent", () => {
    /** @scenario "A spent search limit stops only the searches" */
    it("skips the sentence and still answers the check", async () => {
      const keys = gatewayAnswering({ spent: [SEARCH_KEY] });
      const judge = await started({ environment: BOTH_KEYS });

      await expect(judge.search()).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_hosted_limit_reached",
      });
      expect(keys).not.toContain(CHECKS_KEY);
      await expect(judge.check()).resolves.toMatchObject(ANSWERED);
    });

    /** @scenario "A spent search limit stops only the searches" */
    it("warns that searches reached their own limit, and logs no error", async () => {
      gatewayAnswering({ spent: [SEARCH_KEY] });
      const { secrets, config, spend } = await started({ environment: BOTH_KEYS });
      const logger = { warn: vi.fn(), error: vi.fn() };
      const legs = await HttpInstantEvalGatewayLegs.create({
        config,
        secrets,
        cloudKey: (apiKey) => cloudClassifierKeyOf({ isCloud: true, apiKey }),
        gateway: spend,
        logger,
        keyUse: "smart_search",
      });
      if (legs.outcome !== "gateway") throw new Error("the search legs were not built");
      await legs.keyCheck?.verify();

      await legs.hostedDecisions.classify({
        text: "frustrated users",
        questions: [choiceOf("route", "Which route", ["filter", "free_text"])],
        model: "decision-model-a",
      });

      expect(logger.warn).toHaveBeenCalledWith(
        { status: 402 },
        expect.stringContaining("Smart search gateway key reached its own limit"),
      );
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe("when the search key is not structural", () => {
    /** @scenario "A search key the judge cannot use shuts only the searches" */
    it("skips the sentence on both keys and still answers the check", async () => {
      const keys = gatewayAnswering();
      const judge = await started({ environment: BOTH_KEYS, unstructured: [SEARCH_KEY] });

      await expect(judge.search()).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_provider_unavailable",
      });
      expect(keys).toEqual([]);
      await expect(judge.check()).resolves.toMatchObject(ANSWERED);
    });
  });
});

describe("given no search key", () => {
  describe("when a sentence is judged", () => {
    /** @scenario "With no search key a search bar sentence goes on the gateway key" */
    it("sends it on the checks' key", async () => {
      const keys = gatewayAnswering();
      const judge = await started({ environment: { INSTANT_EVAL_GATEWAY_API_KEY: CHECKS_KEY } });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect([...new Set(keys)]).toEqual([CHECKS_KEY]);
    });
  });
});

describe("given a route table that names the hosted classifier", () => {
  describe("when a sentence is judged with a search key set", () => {
    /** @scenario "A table that names the hosted classifier keeps search bar sentences on it" */
    it("asks the hosted classifier, never the gateway", async () => {
      const keys = gatewayAnswering();
      const classifier = vi.fn(async () => ({
        verdicts: [{ questionId: "route", label: "filter" }],
        inputTokens: 9,
        isTextTruncated: false,
      }));
      const judge = await started({
        environment: BOTH_KEYS,
        table: syntheticRouteTable({ kinds: SYNTHETIC_KINDS }),
        classifier: MemoryInstantEvalClassifierChannel.create({ answer: classifier }),
      });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect(classifier).toHaveBeenCalledTimes(1);
      expect(keys).toEqual([]);
    });
  });
});
