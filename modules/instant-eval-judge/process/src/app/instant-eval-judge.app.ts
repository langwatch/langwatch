import type { EventingCommands, ProcessStore } from "@langwatch/eventing";
import {
  estimateInstantEvalRequestTokens,
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING,
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
  type InstantEvalClassification,
  instantEvalJudgeConfig,
  type InstantEvalJudgeAnswer,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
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
  type InstantEvalRoutedJudgeEstimate,
  type InstantEvalRoutedJudgeEstimateInput,
  type InstantEvalRoutedSearchCall,
  type InstantEvalRoutedSearchCallInput,
  type InstantEvalJudgeCompletionAnswer,
  type InstantEvalJudgeCompletionCall,
  type InstantEvalScenarioJudgeAnswer,
  type InstantEvalScenarioJudgeCall,
  isInstantEvalGeminiDecisionsModel,
  isInstantEvalJudgeLlmKind,
  isLangWatchJudgeHost,
  SEARCH_ROUTE,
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
  searchGatewayApiKey,
} from "../channels/instant-eval-llm-judge.channel.ts";
import {
  buildInstantEvalJudgeFactsPipeline,
  type InstantEvalJudgeFactsPipeline,
} from "../eventing/instant-eval-judge-facts.pipeline.ts";
import {
  buildInstantEvalJudgeOwnModelSpendPipeline,
  type InstantEvalJudgeOwnModelSpendPipeline,
} from "../eventing/instant-eval-judge-own-model-spend.pipeline.ts";
import { OutboxInstantEvalJudgeSpend } from "../eventing/instant-eval-judge-spend.intent.ts";
import {
  buildInstantEvalJudgeSpendPipeline,
  type InstantEvalJudgeSpendPipeline,
} from "../eventing/instant-eval-judge-spend.pipeline.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeQueryHoldPricingOf,
  routedBackendNamesOf,
  instantEvalJudgeRouteIssuesOf,
  instantEvalJudgeRouteTableWithout,
  instantEvalJudgeSmartSearchTableOf,
} from "../rules/instant-eval-judge-route-boot.rules.ts";
import { instantEvalJudgeRoutedEstimateOf } from "../rules/instant-eval-judge-routed-estimate.rules.ts";
import {
  instantEvalJudgeSearchCallOf,
  isSearchReachingAnLlm,
} from "../rules/instant-eval-judge-search-call.rules.ts";
import { InstantEvalJudgeCompletionService } from "../services/instant-eval-judge-completion.service.ts";
import { InstantEvalJudgeFactsService } from "../services/instant-eval-judge-facts.service.ts";
import { InstantEvalJudgeOwnModelSpendHandOffService } from "../services/instant-eval-judge-own-model-spend-hand-off.service.ts";
import { InstantEvalJudgeOwnModelUsageService } from "../services/instant-eval-judge-own-model-usage.service.ts";
import { InstantEvalJudgeRouterService } from "../services/instant-eval-judge-router.service.ts";
import { InstantEvalJudgeSpendNotConnectedError } from "../services/instant-eval-judge-spend-append.service.ts";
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

const ownModelSpendLogger = createLogger("langwatch:instant-eval-judge:own-model-spend");

/** The KSUID resource a judge call with no retry key mints its spend id under. */
const INSTANT_EVAL_JUDGE_KSUID_RESOURCE = "instantevaljudge";

/**
 * Where a route problem or a routing setting set aside at start is logged, unless the channels
 * name their own.
 */
const defaultLogger = createLogger("langwatch:instant-evals:routes");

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
    searchGatewayApiKey,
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
  readonly #completion: InstantEvalJudgeCompletionService;
  readonly #queryHoldPricing: InstantEvalPricing;
  readonly #routeTable: InstantEvalJudgeRouteTable;
  readonly #routePricing: InstantEvalJudgeRoutePricing;
  readonly #isCloud: boolean;
  /** A configured table can answer a routed search call on this install. */
  readonly #isRouterAnswering: boolean;
  /** The route of a call that carries none: set only where no hosted classifier answers. */
  readonly #defaultRoute: InstantEvalJudgeRouteRequest | undefined;
  #spendCommands: EventingCommands<InstantEvalJudgeSpendPipeline> | undefined;
  #spendOutbox: OutboxInstantEvalJudgeSpend | undefined;
  readonly #ownModelSpend: InstantEvalJudgeOwnModelSpendPipeline;
  readonly #ownModelSpendHandOff = InstantEvalJudgeOwnModelSpendHandOffService.create();

  private constructor(setup: InstantEvalJudgeSetup) {
    const { decisionModels } = setup.channels;
    this.#facts = InstantEvalJudgeFactsService.create({ repositories: setup.repositories });
    const limiter = InstantEvalJudgeModule.limiterOf(setup);
    const routePricing = setup.config.judgeRoutePricing ?? INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING;
    const routeTable = InstantEvalJudgeModule.routableTableOf({
      setup,
      table: setup.config.judgeRoutes ?? INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
      pricing: routePricing,
    });
    this.#routeTable = routeTable;
    this.#routePricing = routePricing;
    this.#isCloud = isLangWatchJudgeHost(setup.config);
    const isTableConfigured = setup.config.judgeRoutes !== undefined;
    // A configured table decides alone: the hosted classifier answers only where it names one.
    const classifier =
      isTableConfigured && !namesHostedClassifier(routeTable)
        ? undefined
        : setup.channels.classifier;
    this.#classifier = classifier;
    this.#isRouterAnswering =
      isTableConfigured && this.#isCloud && isSearchReachingAnLlm({ table: routeTable });
    // With no hosted classifier here, a call that carries no route takes the search route.
    const defaultRoute =
      classifier === undefined && this.#isRouterAnswering ? SEARCH_ROUTE : undefined;
    this.#defaultRoute = defaultRoute;
    if (defaultRoute) InstantEvalJudgeModule.logUnroutedKinds({ setup, table: routeTable });
    this.#queryHoldPricing = instantEvalJudgeQueryHoldPricingOf({
      table: routeTable,
      pricing: routePricing,
      hasHostedClassifier: classifier !== undefined,
    });
    const routing = { table: routeTable, pricing: routePricing, classifier, limiter };
    const { hostedDecisions, llmJudge, smartSearch } = setup.channels;
    const router = InstantEvalJudgeRouterService.create({ ...routing, hostedDecisions, llmJudge });
    // Its own table and no classifier: a sentence is never sent to the hosted classifier instead.
    const smartSearchRouter = smartSearch
      ? InstantEvalJudgeRouterService.create({
          ...routing,
          table: InstantEvalJudgeModule.smartSearchTableOf({ setup, table: routeTable }),
          classifier: undefined,
          hostedDecisions: smartSearch.hostedDecisions,
          llmJudge: smartSearch.llmJudge,
        })
      : undefined;
    this.#judge = InstantEvalJudgeService.create({
      router,
      smartSearchRouter,
      routePricing,
      repositories: setup.repositories,
      classifier,
      decisionModels,
      spend: setup.channels.spend,
      flags: setup.channels.flags,
      ownModelUsageHandOff: this.#ownModelSpendHandOff,
      limiter,
      isCloud: this.#isCloud,
      defaultRoute,
      // The call already carries its route, so the ceiling is asked for whatever it asks.
      routedSearchCeilingNanoUsd: ({ text, questions, route }) => {
        const call = this.#searchCall({
          text,
          questions,
          coverage: "every_call",
          ...(route ? { route } : {}),
        });
        return call.outcome === "routed" ? call.ceilingNanoUsd : undefined;
      },
      recordSpendPriced: async (fact) => {
        if (!this.#spendCommands) {
          throw new InstantEvalJudgeSpendNotConnectedError(
            "the Instant Evals judge spend pipeline is not connected",
          );
        }
        // A charge already owed, one group per organization: the backlog bound never refuses it.
        await this.#spendCommands.recordSpendPriced.send(fact, { exemptFromBacklogBound: true });
      },
      spendOutbox: {
        keep: async (input) => {
          if (!this.#spendOutbox) {
            throw new InstantEvalJudgeSpendNotConnectedError(
              "the Instant Evals judge spend outbox is not connected",
            );
          }
          await this.#spendOutbox.keep(input);
        },
      },
      mintRequestId: () => generate(INSTANT_EVAL_JUDGE_KSUID_RESOURCE).toString(),
      now: nowInstant,
    });
    this.#ownModelSpend = buildInstantEvalJudgeOwnModelSpendPipeline({
      ledger: InstantEvalJudgeOwnModelUsageService.create({
        spend: setup.channels.spend,
        logger: ownModelSpendLogger,
        now: nowInstant,
        mintRequestId: () => generate(INSTANT_EVAL_JUDGE_KSUID_RESOURCE).toString(),
      }),
    });
    this.#scenarioJudge = InstantEvalScenarioJudgeService.create({
      judge: this.#judge,
      router,
      table: routeTable,
      pricing: routePricing,
      llmJudge: setup.channels.llmJudge,
      limiter,
    });
    this.#completion = InstantEvalJudgeCompletionService.create({
      judge: this.#judge,
      table: routeTable,
      pricing: routePricing,
      llmJudge: setup.channels.llmJudge,
      limiter,
      searchCall: (input) => this.#searchCall(input),
    });
  }

  static async create(setup: InstantEvalJudgeConfiguredSetup): Promise<InstantEvalJudgeModule> {
    const { classifier, gatewayKeyCheck, smartSearch } = setup.channels;
    const keyChecks = {
      "instant-eval-gateway-key-check": gatewayKeyCheck,
      "instant-eval-search-gateway-key-check": smartSearch?.gatewayKeyCheck,
    };
    if (classifier) {
      setup.resources.own(
        "Instant Evals classifier",
        () => classifier.close?.() ?? Promise.resolve(),
      );
    }
    for (const [name, check] of Object.entries(keyChecks)) {
      if (!check) continue;
      // At start, not here: the gateway API refuses calls while the process is constructing.
      setup.resources.ownService({
        name,
        start: () => check.verify(),
        stop: () => void 0,
      });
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
    const logger = setup.channels.logger ?? defaultLogger;
    for (const { problem, variable, reason } of malformed) {
      logger.error(
        { problem, variable },
        `Instant Evals routing is off: ${variable} ${reason}; the judge runs unrouted, as if INSTANT_EVAL_JUDGE_ROUTES and INSTANT_EVAL_JUDGE_PRICING were unset`,
      );
    }
    return { ...setup, config: { ...setup.config, judgeRoutes, judgeRoutePricing } };
  }

  /**
   * The route table with every backend it cannot bill or call switched off: no price, or, for a
   * configured table, nothing here to call it with (only the gateway holds a Gemini decisions model
   * or systemone). Each is logged at error; none refuses start (ADR-190 decision 15).
   */
  private static routableTableOf({
    setup,
    table,
    pricing,
  }: {
    setup: InstantEvalJudgeSetup;
    table: InstantEvalJudgeRouteTable;
    pricing: InstantEvalJudgeRoutePricing;
  }): InstantEvalJudgeRouteTable {
    const { classifier, hostedDecisions, llmJudge, gatewayKeyCheck } = setup.channels;
    const isHeld = (backend: InstantEvalJudgeRouteTable["backends"][string]): boolean => {
      if (backend.kind === "jev") return classifier !== undefined;
      if (isInstantEvalJudgeLlmKind(backend.kind)) return llmJudge.isConfigured(backend.kind);
      const isGatewayOnly =
        backend.kind === "systemone" || isInstantEvalGeminiDecisionsModel(backend.model);
      return hostedDecisions !== undefined && (!isGatewayOnly || gatewayKeyCheck !== undefined);
    };
    const issues = instantEvalJudgeRouteIssuesOf({
      table,
      pricing,
      ...(setup.config.judgeRoutes ? { isHeld } : {}),
    });
    const logger = setup.channels.logger ?? defaultLogger;
    for (const { backend, problem, message } of issues) {
      logger.error({ problem, backend }, `Instant Evals route: ${message}; that backend is off`);
    }
    return instantEvalJudgeRouteTableWithout({ table, backends: issues.map((i) => i.backend) });
  }

  /**
   * What the search bar's sentences, category questions, are routed on: the table with no hosted
   * classifier. One that leaves them no model is logged at error, and they skip.
   */
  private static smartSearchTableOf({
    setup,
    table,
  }: {
    setup: InstantEvalJudgeSetup;
    table: InstantEvalJudgeRouteTable;
  }): InstantEvalJudgeRouteTable {
    const routed = instantEvalJudgeSmartSearchTableOf(table);
    const options = ["filter", "free_text"].map((name) => ({ name, description: "" }));
    const call = instantEvalJudgeSearchCallOf({
      table: routed,
      pricing: setup.config.judgeRoutePricing ?? INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING,
      isCloud: true,
      coverage: "every_call",
      text: "",
      questions: [{ id: "route", kind: "category", instructions: "", options }],
    });
    if (call.outcome === "unrouted") {
      (setup.channels.logger ?? defaultLogger).error(
        { problem: "smart_search_unanswered" },
        "Instant Evals route: no model but the hosted classifier for category questions on the search route, and INSTANT_EVAL_SEARCH_GATEWAY_API_KEY keeps search bar sentences off it; they skip",
      );
    }
    return routed;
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

  /** Whether LangWatch's hosted judge answers here: the hosted classifier or a routed table. */
  async isClassifierConfigured(): Promise<boolean> {
    return this.#classifier !== undefined || this.#isRouterAnswering;
  }

  async queryHoldPricing(): Promise<InstantEvalPricing> {
    return this.#queryHoldPricing;
  }

  async routedSearchCall(
    input: InstantEvalRoutedSearchCallInput,
  ): Promise<InstantEvalRoutedSearchCall> {
    return this.#searchCall(input);
  }

  async routedJudgeEstimate(
    input: InstantEvalRoutedJudgeEstimateInput,
  ): Promise<InstantEvalRoutedJudgeEstimate> {
    const estimate = instantEvalJudgeRoutedEstimateOf({
      table: this.#routeTable,
      pricing: this.#routePricing,
      isCloud: this.#isCloud,
      ...input,
      route: input.route ?? this.#defaultRoute,
    });
    if (estimate.outcome !== "unrouted" || this.#classifier !== undefined) return estimate;
    // Neither the table nor a hosted classifier answers this call, so a run of it is skipped.
    return { outcome: "unpriced", judgedTokens: estimateInstantEvalRequestTokens(input) };
  }

  #searchCall(
    input: InstantEvalRoutedSearchCallInput & { route?: InstantEvalJudgeRouteRequest },
  ): InstantEvalRoutedSearchCall {
    return instantEvalJudgeSearchCallOf({
      table: this.#routeTable,
      pricing: this.#routePricing,
      isCloud: this.#isCloud,
      hasHostedClassifier: this.#classifier !== undefined,
      ...input,
    });
  }

  /** A kind with no slot is skipped where no hosted classifier can answer it; start says so. */
  private static logUnroutedKinds({
    setup,
    table,
  }: {
    setup: InstantEvalJudgeSetup;
    table: InstantEvalJudgeRouteTable;
  }): void {
    const logger = setup.channels.logger ?? defaultLogger;
    for (const kind of ["score", "category"] as const) {
      if (table.kinds[kind]) continue;
      logger.error(
        { problem: "route_kind_unanswered", kind },
        `Instant Evals route: no slot for ${kind} questions and no hosted classifier; they skip`,
      );
    }
  }

  classify(input: InstantEvalClassification): Promise<InstantEvalJudgement> {
    return this.#judge.classifyUnmetered(input);
  }

  judge(input: InstantEvalJudgeCall): Promise<InstantEvalJudgeAnswer> {
    return this.#judge.judge(input);
  }

  judgeScenario(input: InstantEvalScenarioJudgeCall): Promise<InstantEvalScenarioJudgeAnswer> {
    return this.#scenarioJudge.judge(input);
  }

  complete(input: InstantEvalJudgeCompletionCall): Promise<InstantEvalJudgeCompletionAnswer> {
    return this.#completion.complete(input);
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
    return buildInstantEvalJudgeSpendPipeline({
      facts: this.#facts,
      judge: this.#judge,
      pruneRecorded: async () => {
        await this.#spendOutbox?.pruneRecorded();
      },
    });
  }

  /** The pipeline `instant_eval_judge_own_model_spend` registers: usage the ledger threw on. */
  ownModelSpendPipeline(): InstantEvalJudgeOwnModelSpendPipeline {
    return this.#ownModelSpend;
  }

  /** Binds the own model spend pipeline's sender to the calls' hand-off. */
  connectOwnModelSpendCommands(
    commands: EventingCommands<InstantEvalJudgeOwnModelSpendPipeline>,
  ): void {
    this.#ownModelSpendHandOff.connect(commands);
  }

  /** Binds the spend pipeline's own senders; every priced fact goes through them. */
  connectSpendCommands(commands: EventingCommands<InstantEvalJudgeSpendPipeline>): void {
    this.#spendCommands = commands;
  }

  /** Binds the outbox that keeps a priced fact the queue did not take (ADR-250 decision 10). */
  connectSpendOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents" | "deleteDispatchedBefore">;
  }): void {
    this.#spendOutbox = OutboxInstantEvalJudgeSpend.create(processStore);
  }
}

/** Whether a route, a fallback or the turn decision can reach a hosted classifier backend. */
function namesHostedClassifier(table: InstantEvalJudgeRouteTable): boolean {
  return [...routedBackendNamesOf(table)].some(
    (name) => table.backends[name]?.kind === "jev" && table.backends[name]?.enabled === true,
  );
}
