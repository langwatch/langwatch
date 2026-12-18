import type { EventingCommands } from "@langwatch/eventing";
import {
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING,
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
  type InstantEvalClassification,
  instantEvalJudgeConfig,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeBackendKind,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
  type InstantEvalJudgeLedgerSpend,
  type InstantEvalJudgeLedgerSpendCopy,
  type InstantEvalJudgeServerConfig,
  instantEvalJudgeRoutingSettingsOf,
  type InstantEvalJudgeSpendRecord,
  type InstantEvalJudgeSpendTotal,
  type InstantEvalJudgement,
  type InstantEvalPricing,
  type InstantEvalRoutedSearchCall,
  type InstantEvalRoutedSearchCallInput,
  type InstantEvalScenarioJudgeAnswer,
  type InstantEvalScenarioJudgeCall,
  isLangWatchJudgeHost,
} from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import { anthropicApiKey, geminiApiKey, openAiApiKey } from "@langwatch/secrets";
import { nowInstant } from "@langwatch/time";

import {
  classifierApiKey,
  type InstantEvalClassifierChannel,
  type InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import { hostedDecisionsApiKey } from "../channels/instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalJudgeChannels } from "../channels/instant-eval-judge.channels.ts";
import {
  gatewayApiKey,
  llmJudgeAnthropicApiKey,
  llmJudgeGeminiApiKey,
  llmJudgeOpenAiApiKey,
} from "../channels/instant-eval-llm-judge.channel.ts";
import {
  buildInstantEvalJudgeFactsPipeline,
  type InstantEvalJudgeFactsPipeline,
} from "../eventing/instant-eval-judge-facts.pipeline.ts";
import {
  buildInstantEvalJudgeSpendPipeline,
  type InstantEvalJudgeSpendPipeline,
} from "../eventing/instant-eval-judge-spend.pipeline.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeQueryHoldPricingOf,
  instantEvalJudgeRouteBootIssues,
} from "../rules/instant-eval-judge-route-boot.rules.ts";
import { instantEvalJudgeSearchCallOf } from "../rules/instant-eval-judge-search-call.rules.ts";
import { InstantEvalJudgeFactsService } from "../services/instant-eval-judge-facts.service.ts";
import { InstantEvalJudgeRouterService } from "../services/instant-eval-judge-router.service.ts";
import { InstantEvalJudgeService } from "../services/instant-eval-judge.service.ts";
import { InstantEvalRateLimiterService } from "../services/instant-eval-rate-limiter.service.ts";
import { InstantEvalScenarioJudgeService } from "../services/instant-eval-scenario-judge.service.ts";

/** The setup as the process hands it over: a routing variable may still be malformed. */
type InstantEvalJudgeConfiguredSetup = FeatureSetup<
  typeof InstantEvalJudgeModule.dependencies,
  InstantEvalJudgeServerConfig,
  InstantEvalJudgeRepositories,
  InstantEvalJudgeChannels
>;

/** The config the judge is built on: routing either read in full or unset (ADR-190 decision 17). */
type InstantEvalJudgeRoutingConfig = Omit<
  InstantEvalJudgeServerConfig,
  "judgeRoutes" | "judgeRoutePricing"
> & {
  readonly judgeRoutes: InstantEvalJudgeRouteTable | undefined;
  readonly judgeRoutePricing: InstantEvalJudgeRoutePricing | undefined;
};

type InstantEvalJudgeSetup = FeatureSetup<
  typeof InstantEvalJudgeModule.dependencies,
  InstantEvalJudgeRoutingConfig,
  InstantEvalJudgeRepositories,
  InstantEvalJudgeChannels
>;

/** Seconds of refill a bucket holds as burst, at the sustained rate. */
const BUCKET_BURST_SECONDS = 2;

/** The KSUID resource a judge call with no retry key mints its spend id under. */
const INSTANT_EVAL_JUDGE_KSUID_RESOURCE = "instantevaljudge";

/** Where a routing setting set aside at start is logged, unless the channels name their own. */
const routingLogger = createLogger("langwatch:instant-evals:routing");

/**
 * The Instant Evals judge, a dependency leaf with no peer Api (ADR-174 decision 13). It owns the
 * cloud classifier and its settings, folds the facts its judge call checks, and records each
 * priced call as its own fact.
 */
export class InstantEvalJudgeModule implements InstantEvalJudgeApi {
  static readonly contract = InstantEvalJudgeApi;
  static readonly dependencies = {};
  static readonly config = instantEvalJudgeConfig;
  /**
   * LangWatch's classifier and router keys, read only where LangWatch runs the install. Each
   * router key unset falls back to the platform's own key for its provider.
   */
  static readonly secrets = {
    classifierApiKey,
    hostedDecisionsApiKey,
    gatewayApiKey,
    llmJudgeAnthropicApiKey,
    llmJudgeGeminiApiKey,
    llmJudgeOpenAiApiKey,
    anthropicApiKey,
    geminiApiKey,
    openAiApiKey,
  } as const;

  readonly #facts: InstantEvalJudgeFactsService;
  readonly #classifier: InstantEvalClassifierChannel | undefined;
  readonly #judge: InstantEvalJudgeService;
  readonly #scenarioJudge: InstantEvalScenarioJudgeService;
  readonly #queryHoldPricing: InstantEvalPricing;
  readonly #routeTable: InstantEvalJudgeRouteTable;
  readonly #routePricing: InstantEvalJudgeRoutePricing;
  readonly #isCloud: boolean;
  #spendCommands: EventingCommands<InstantEvalJudgeSpendPipeline> | undefined;

  private constructor(setup: InstantEvalJudgeSetup) {
    const { classifier, decisionModels } = setup.channels;
    this.#facts = InstantEvalJudgeFactsService.create({ repositories: setup.repositories });
    this.#classifier = classifier;
    const limiter = InstantEvalJudgeModule.limiterOf(setup);
    const routePricing = setup.config.judgeRoutePricing ?? INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING;
    const routeTable = setup.config.judgeRoutes ?? INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE;
    InstantEvalJudgeModule.assertRoutable({ setup, table: routeTable, pricing: routePricing });
    this.#routeTable = routeTable;
    this.#routePricing = routePricing;
    this.#isCloud = isLangWatchJudgeHost(setup.config);
    this.#queryHoldPricing = instantEvalJudgeQueryHoldPricingOf({
      table: routeTable,
      pricing: routePricing,
    });
    const router = InstantEvalJudgeRouterService.create({
      table: routeTable,
      pricing: routePricing,
      classifier,
      hostedDecisions: setup.channels.hostedDecisions,
      llmJudge: setup.channels.llmJudge,
      limiter,
    });
    this.#judge = InstantEvalJudgeService.create({
      router,
      routePricing,
      repositories: setup.repositories,
      classifier,
      decisionModels,
      spend: setup.channels.spend,
      limiter,
      isCloud: this.#isCloud,
      routedSearchCeilingNanoUsd: (input) => {
        const call = this.#searchCall(input);
        return call.outcome === "routed" ? call.ceilingNanoUsd : undefined;
      },
      recordSpendPriced: async (fact) => {
        if (!this.#spendCommands) {
          throw new Error("the Instant Evals judge spend pipeline is not connected");
        }
        await this.#spendCommands.recordSpendPriced.send(fact);
      },
      mintRequestId: () => generate(INSTANT_EVAL_JUDGE_KSUID_RESOURCE).toString(),
      now: nowInstant,
    });
    this.#scenarioJudge = InstantEvalScenarioJudgeService.create({
      judge: this.#judge,
      router,
      table: routeTable,
      pricing: routePricing,
      llmJudge: setup.channels.llmJudge,
      limiter,
    });
  }

  static async create(setup: InstantEvalJudgeConfiguredSetup): Promise<InstantEvalJudgeModule> {
    const { classifier } = setup.channels;
    if (classifier) {
      setup.resources.own(
        "Instant Evals classifier",
        () => classifier.close?.() ?? Promise.resolve(),
      );
    }
    return new InstantEvalJudgeModule(InstantEvalJudgeModule.routingSetupOf(setup));
  }

  /**
   * The setup with a malformed route table or price list set aside, with its partner: logged once
   * at error under its problem code, and the judge runs unrouted, never refusing start.
   */
  private static routingSetupOf(setup: InstantEvalJudgeConfiguredSetup): InstantEvalJudgeSetup {
    const { judgeRoutes, judgeRoutePricing, malformed } = instantEvalJudgeRoutingSettingsOf(
      setup.config,
    );
    const logger = setup.channels.logger ?? routingLogger;
    for (const { problem, variable, reason } of malformed) {
      logger.error(
        { problem, variable },
        `Instant Evals routing is off: ${variable} ${reason}; the judge runs unrouted, as if INSTANT_EVAL_JUDGE_ROUTES and INSTANT_EVAL_JUDGE_PRICING were unset`,
      );
    }
    return { ...setup, config: { ...setup.config, judgeRoutes, judgeRoutePricing } };
  }

  /**
   * Refuses to boot on a route table it cannot bill or call: every backend a slot can reach needs
   * a price and, for a configured table, this install's key and channel for its kind.
   */
  private static assertRoutable({
    setup,
    table,
    pricing,
  }: {
    setup: InstantEvalJudgeSetup;
    table: InstantEvalJudgeRouteTable;
    pricing: InstantEvalJudgeRoutePricing;
  }): void {
    const { classifier, hostedDecisions, llmJudge } = setup.channels;
    const isHeld = (kind: InstantEvalJudgeBackendKind): boolean => {
      if (kind === "jev") return classifier !== undefined;
      if (kind === "decisions") return hostedDecisions !== undefined;
      return llmJudge.isConfigured(kind);
    };
    const issues = instantEvalJudgeRouteBootIssues({
      table,
      pricing,
      ...(setup.config.judgeRoutes
        ? { isHeld, isGatewayOn: setup.config.gatewayBaseUrl !== undefined }
        : {}),
    });
    if (issues.length === 0) return;
    throw new Error(
      `INSTANT_EVAL_JUDGE_ROUTES and INSTANT_EVAL_JUDGE_PRICING cannot route: ${issues.join("; ")}`,
    );
  }

  private static limiterOf({
    config,
    repositories,
  }: InstantEvalJudgeSetup): InstantEvalRateLimiter {
    const tokensPerSecond = config.globalTokensPerSecond;
    const tenantTokensPerSecond = Math.min(tokensPerSecond, config.tenantTokensPerSecond);
    return InstantEvalRateLimiterService.create({
      buckets: repositories.rateLimits,
      tokensPerSecond,
      capacity: tokensPerSecond * BUCKET_BURST_SECONDS,
      tenantTokensPerSecond,
      tenantCapacity: tenantTokensPerSecond * BUCKET_BURST_SECONDS,
    });
  }

  async isClassifierConfigured(): Promise<boolean> {
    return this.#classifier !== undefined;
  }

  async queryHoldPricing(): Promise<InstantEvalPricing> {
    return this.#queryHoldPricing;
  }

  async routedSearchCall(
    input: InstantEvalRoutedSearchCallInput,
  ): Promise<InstantEvalRoutedSearchCall> {
    return this.#searchCall(input);
  }

  #searchCall(input: InstantEvalRoutedSearchCallInput): InstantEvalRoutedSearchCall {
    return instantEvalJudgeSearchCallOf({
      table: this.#routeTable,
      pricing: this.#routePricing,
      isCloud: this.#isCloud,
      ...input,
    });
  }

  classify(input: InstantEvalClassification): Promise<InstantEvalJudgement> {
    return this.#judge.classifyOnce(input);
  }

  judge(input: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer> {
    return this.#judge.judge(input);
  }

  judgeScenario(input: InstantEvalScenarioJudgeCall): Promise<InstantEvalScenarioJudgeAnswer> {
    return this.#scenarioJudge.judge(input);
  }

  async isScenarioJudgeConfigured(): Promise<boolean> {
    return this.#scenarioJudge.isConfigured();
  }

  recordSpend(input: InstantEvalJudgeSpendRecord): Promise<void> {
    return this.#judge.recordSpend(input);
  }

  copyLedgerSpend(input: InstantEvalJudgeLedgerSpend): Promise<InstantEvalJudgeLedgerSpendCopy> {
    return this.#facts.copyLedgerSpend(input);
  }

  getSpendTotal(input: { organizationId: string }): Promise<InstantEvalJudgeSpendTotal> {
    return this.#facts.getSpendTotalNanoUsd(input);
  }

  factsPipeline(): InstantEvalJudgeFactsPipeline {
    return buildInstantEvalJudgeFactsPipeline({ facts: this.#facts });
  }

  spendPipeline(): InstantEvalJudgeSpendPipeline {
    return buildInstantEvalJudgeSpendPipeline({ facts: this.#facts });
  }

  /** Binds the spend pipeline's own senders; every priced fact goes through them. */
  connectSpendCommands(commands: EventingCommands<InstantEvalJudgeSpendPipeline>): void {
    this.#spendCommands = commands;
  }
}
