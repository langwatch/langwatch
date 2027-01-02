import type { FeatureFlagKey } from "@langwatch/feature-flag-contract";
/**
 * The search bar's own gateway key: its budget stops searches alone, and neither the checks' key
 * nor the hosted classifier is used in its place. Judged through the module and its live channels.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import {
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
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
/** Names the hosted classifier, `decision-b`, as the fallback of a category question's model. */
const TABLE_WITH_CLASSIFIER = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
/** Its category questions take this one entry on the search route. */
const tableSearchingWith = (instant: unknown) =>
  syntheticRouteTable({
    backends: { "decision-a": { kind: "decisions", model: "decision-model-a" } },
    kinds: {
      category: {
        ...SYNTHETIC_KINDS.category,
        routes: { search: { short: { instant }, arithmetic: { instant } } },
      },
    },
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

/** A gateway that answers every key but the spent and failing, listing each call's key. */
function gatewayAnswering({
  spent = [],
  failing = [],
}: { spent?: readonly string[]; failing?: readonly string[] } = {}): string[] {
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
      if (failing.includes(key)) return { statusCode: 503, data: {} };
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

/** The hosted classifier, whose live channel holds its own socket, and the calls it took. */
function hostedClassifier() {
  const answer = vi.fn(async () => ({
    verdicts: [{ questionId: "route", label: "filter" }],
    inputTokens: 9,
    isTextTruncated: false,
  }));
  return { answer, channel: MemoryInstantEvalClassifierChannel.create({ answer }) };
}

const STRUCTURAL = { config: { traceContent: "structural" }, revokedAt: null };

async function started({
  environment,
  table = TABLE,
  searchKey = async () => STRUCTURAL,
  classifier,
  switches = [],
}: {
  environment: Record<string, string>;
  /** `null` starts with no table configured. */
  table?: InstantEvalJudgeRouteTable | null;
  /** What the gateway holds for the search key. */
  searchKey?: () => Promise<{ config: unknown; revokedAt: unknown } | null>;
  classifier?: MemoryInstantEvalClassifierChannel;
  /** The hosted model switches turned on for the organization. */
  switches?: readonly FeatureFlagKey[];
}) {
  const config = {
    classifierBaseUrl: undefined,
    classifierModel: undefined,
    gatewayBaseUrl: GATEWAY,
    globalTokensPerSecond: 300_000,
    tenantTokensPerSecond: 150_000,
    judgeRoutes: table ?? undefined,
    judgeRoutePricing: table ? PRICING : undefined,
    openAiBaseUrl: undefined,
    isSaas: true,
    nodeEnvironment: "production",
  };
  const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  const findVirtualKeyBySecret = async (secret: string) =>
    secret === SEARCH_KEY ? searchKey() : STRUCTURAL;
  const spend = Object.assign(MemoryInstantEvalProviderSpendChannel.create(), {
    findVirtualKeyBySecret,
  });
  const flags = MemoryInstantEvalHostedSwitchesChannel.create();
  for (const flag of switches) flags.set({ flag, organizationId: "organization-1", state: "on" });
  const logger = { error: vi.fn() };
  const live = await HttpInstantEvalJudgeChannels.create({
    config,
    secrets,
    bound: { spend, flags },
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
    channels: { ...live, classifier, logger },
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
    logger,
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
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
      });

      await expect(judge.search()).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_hosted_limit_reached",
      });
      expect([...new Set(keys)]).toEqual([SEARCH_KEY]);
      expect(answer).not.toHaveBeenCalled();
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

  describe("when the search key cannot be used", () => {
    /** @scenario "A search key the judge cannot use shuts only the searches" */
    it.each([
      ["unknown", async () => null],
      ["revoked", async () => ({ ...STRUCTURAL, revokedAt: new Date(0) })],
      ["unreadable", () => Promise.reject(new Error("the gateway is down"))],
      ["not structural", async () => ({ ...STRUCTURAL, config: { traceContent: "content" } })],
    ])("skips the sentence on an %s key and still answers the check", async (_, searchKey) => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
        searchKey,
      });

      await expect(judge.search()).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_provider_unavailable",
      });
      expect(keys).toEqual([]);
      expect(answer).not.toHaveBeenCalled();
      await expect(judge.check()).resolves.toMatchObject(ANSWERED);
    });
  });

  describe("when the models behind the search key are down", () => {
    /** @scenario "A search bar sentence whose models are down is skipped" */
    it("skips the sentence, using neither the hosted classifier nor the checks' key", async () => {
      const keys = gatewayAnswering({ failing: [SEARCH_KEY] });
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
      });

      const judgement = await judge.search();

      expect(judgement.verdicts).toEqual([]);
      expect(judgement.skippedReason).toBeDefined();
      expect([...new Set(keys)]).toEqual([SEARCH_KEY]);
      expect(answer).not.toHaveBeenCalled();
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
  describe("when a sentence and a check are judged with a search key set", () => {
    /** @scenario "A search key moves search bar sentences off the hosted classifier" */
    it("sends the sentence on the search key and the check to the hosted classifier", async () => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
      });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect([...new Set(keys)]).toEqual([SEARCH_KEY]);
      expect(answer).not.toHaveBeenCalled();

      keys.length = 0;
      await expect(judge.check()).resolves.toMatchObject(ANSWERED);
      expect(answer).toHaveBeenCalledTimes(1);
      expect(keys).toEqual([]);
      expect(judge.logger.error).not.toHaveBeenCalled();
    });
  });

  describe("when its search entry asks the hosted classifier first", () => {
    /** @scenario "A hosted classifier step is left out of a search bar sentence's route" */
    it("asks only the model after it, on the search key", async () => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: tableSearchingWith({
          steps: [
            { backend: "decision-b", threshold: 0.5, expectedShare: 1 },
            { backend: "decision-a", expectedShare: 0.5 },
          ],
        }),
        classifier: channel,
      });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect([...new Set(keys)]).toEqual([SEARCH_KEY]);
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe("when a sentence is judged with no search key", () => {
    /** @scenario "With no search key a search bar sentence stays on the hosted classifier" */
    it("asks the hosted classifier, never the gateway", async () => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: { INSTANT_EVAL_GATEWAY_API_KEY: CHECKS_KEY },
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
      });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect(answer).toHaveBeenCalledTimes(1);
      expect(keys).toEqual([]);
    });
  });
});

describe("given a search key and no other model for a search", () => {
  describe("when the judge starts and a sentence is judged", () => {
    /** @scenario "A route table that leaves searches no other model skips them and says so at start" */
    it.each([
      [
        "a table that sends them to the hosted classifier",
        tableSearchingWith({ primary: "decision-b" }),
      ],
      ["a table that routes no category question", syntheticRouteTable()],
      ["no table", null],
    ])("logs it and skips the sentence with %s", async (_, table) => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({ environment: BOTH_KEYS, table, classifier: channel });

      expect(judge.logger.error).toHaveBeenCalledWith(
        { problem: "smart_search_unanswered" },
        expect.stringContaining("INSTANT_EVAL_SEARCH_GATEWAY_API_KEY"),
      );
      const judgement = await judge.search();
      expect(judgement.verdicts).toEqual([]);
      expect(judgement.skippedReason).toBeDefined();
      expect(keys).toEqual([]);
      expect(answer).not.toHaveBeenCalled();
    });
  });
});

describe("given a search key and an organization with a hosted model switch on", () => {
  describe("when it is kept on the hosted classifier", () => {
    /** @scenario "A search key does not route its search bar sentences" */
    it("asks the hosted classifier and never uses the search key", async () => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
        switches: [INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG],
      });

      await expect(judge.search()).resolves.toMatchObject(ANSWERED);
      expect(answer).toHaveBeenCalledTimes(1);
      expect(keys).toEqual([]);
    });
  });

  describe("when its hosted models are off", () => {
    /** @scenario "A sentence typed in the search bar calls no model" */
    it.each([
      ["alone", [INSTANT_EVALS_HOSTED_DISABLED_FLAG]],
      [
        "with the other switch on too",
        [INSTANT_EVALS_HOSTED_DISABLED_FLAG, INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG],
      ],
    ] as const)("skips the sentence with nothing sent, %s", async (_, switches) => {
      const keys = gatewayAnswering();
      const { answer, channel } = hostedClassifier();
      const judge = await started({
        environment: BOTH_KEYS,
        table: TABLE_WITH_CLASSIFIER,
        classifier: channel,
        switches,
      });

      await expect(judge.search()).resolves.toMatchObject({
        verdicts: [],
        skippedReason: "classifier_not_configured",
      });
      expect(answer).not.toHaveBeenCalled();
      expect(keys).toEqual([]);
    });
  });
});
