import { AnalyticsApi, type LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import type { Actor } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { RETENTION_TABLE_CATEGORY_MAP } from "@langwatch/data-retention-contract/retention-tables";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import {
  type ExplorerInstantEvalProgress,
  type ExplorerInstantEvalRunInput,
  type ExplorerSearchClassification,
  type ExplorerSearchClassificationInput,
  type InstantEvalActor,
  type InstantEvalApi as InstantEvalApiContract,
  InstantEvalApi,
  type InstantEvalRunInput,
  type InstantEvalJudgmentStatus,
  type InstantEvalEstimateWire,
  type InstantEvalFreeAllowance,
  type InstantEvalMonitorJudgementAnswer,
  type InstantEvalMonitorJudgment,
  type InstantEvalOptInAccess,
  type SelfHostedJudgeAccess,
  type InstantEvalQueryJudging,
  type InstantEvalQueryJudgingInput,
  type InstantEvalResultsWire,
  type InstantEvalSampleWire,
  type InstantEvalRunProgress,
  type InstantEvalTraceResultWire,
  type InstantEvalUsageCount,
  type InstantEvalDailyRunCount,
  type InstantEvalRunWire,
  type InstantEvalServerConfig,
  INSTANT_EVAL_RESULTS_FLAG,
  instantEvalConfig,
  instantEvalJudgeModelOf,
  isInstantEvalBounded,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  type InstantEvalJudgeApi,
  type InstantEvalClassifierLimits,
  type InstantEvalJudgement,
  type InstantEvalLateSpend,
  type InstantEvalQuestion,
  type InstantEvalVerdict,
  isLangWatchJudgeHost,
} from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { nowInstant, type Instant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";

import type { InstantEvalJudgeChannel } from "../channels/instant-eval-judging.channel.ts";
import type { InstantEvalChannels } from "../channels/instant-eval.channels.ts";
import {
  DeterministicInstantEvalJudgeChannel,
  MemoryInstantEvalJudgeChannel,
} from "../channels/memory/memory.instant-eval-judging.channel.ts";
import type { InstantEvalRunExecutor } from "../eventing/instant-eval-processing.intent.ts";
import {
  InstantEvalProcessingPipelineAdapter,
  type InstantEvalProcessingPipelineDefinition,
} from "../eventing/instant-eval-processing.pipeline.ts";
import { InstantEvalRunProjectionStore } from "../eventing/instant-eval-run.store.ts";
import type { InstantEvalTraceErasurePipeline } from "../eventing/instant-eval-trace-erasure.pipeline.ts";
import type { EvalResultsRepository } from "../repositories/eval-results.repository.ts";
import type { InstantEvalCancellationRepository } from "../repositories/instant-eval-cancellation.repository.ts";
import type { InstantEvalRepositories } from "../repositories/instant-eval.repositories.ts";
import { evalResultsJudgeModelOf } from "../rules/eval-results-key.rules.ts";
import {
  toExplorerRunInput,
  toExplorerRunProgress,
} from "../rules/instant-eval-explorer-run.rules.ts";
import {
  type InstantEvalJudgeKind,
  instantEvalJudgeKind,
  isInstantEvalJudgedThroughConnect,
  instantEvalJudgeRoute,
  isInstantEvalJudgeChosenOnFirstCall,
} from "../rules/instant-eval-judge-choice.rules.ts";
import {
  toInstantEvalEstimateWire,
  toInstantEvalJudgmentWire,
  toInstantEvalRunWire,
} from "../rules/instant-eval-wire.rules.ts";
import { EvalResultsMonitorService } from "../services/eval-results-monitor.service.ts";
import { EvalResultsRecallService } from "../services/eval-results-recall.service.ts";
import { EvalResultsTraceService } from "../services/eval-results-trace.service.ts";
import { EvalResultsUsageService } from "../services/eval-results-usage.service.ts";
import {
  InstantEvalAccessService,
  type InstantEvalHostedSwitchReader,
} from "../services/instant-eval-access.service.ts";
import { InstantEvalCancelService } from "../services/instant-eval-cancel.service.ts";
import { InstantEvalClassifySearchService } from "../services/instant-eval-classify-search.service.ts";
import { InstantEvalClassifyService } from "../services/instant-eval-classify.service.ts";
import { InstantEvalCloudJudgeService } from "../services/instant-eval-cloud-judge.service.ts";
import { InstantEvalCommandDispatcherService } from "../services/instant-eval-command-dispatcher.service.ts";
import { InstantEvalConnectJudgeService } from "../services/instant-eval-connect-judge.service.ts";
import { InstantEvalCreateService } from "../services/instant-eval-create.service.ts";
import { InstantEvalDecisionModelJudgeService } from "../services/instant-eval-decision-model-judge.service.ts";
import {
  InstantEvalEstimateService,
  type InstantEvalTextSource,
} from "../services/instant-eval-estimate.service.ts";
import { InstantEvalFinishService } from "../services/instant-eval-finish.service.ts";
import { InstantEvalFreeBudgetService } from "../services/instant-eval-free-budget.service.ts";
import { InstantEvalGatewayBudgetService } from "../services/instant-eval-gateway-budget.service.ts";
import { InstantEvalHostedSwitchJudgeService } from "../services/instant-eval-hosted-switch-judge.service.ts";
import { InstantEvalJudgeChoiceService } from "../services/instant-eval-judge-choice.service.ts";
import { InstantEvalJudgePageService } from "../services/instant-eval-judge-page.service.ts";
import { InstantEvalJudgeRowsService } from "../services/instant-eval-judge-rows.service.ts";
import {
  type InstantEvalJudgeSpendCatchUp,
  InstantEvalJudgeSpendCatchUpService,
} from "../services/instant-eval-judge-spend-catch-up.service.ts";
import { InstantEvalJudgedSpendService } from "../services/instant-eval-judged-spend.service.ts";
import { InstantEvalKeptResultsService } from "../services/instant-eval-kept-results.service.ts";
import { InstantEvalOptInService } from "../services/instant-eval-opt-in.service.ts";
import { InstantEvalPayerService } from "../services/instant-eval-payer.service.ts";
import { InstantEvalPlanService } from "../services/instant-eval-plan.service.ts";
import { InstantEvalQueryJudgingService } from "../services/instant-eval-query-judging.service.ts";
import { InstantEvalReadsService } from "../services/instant-eval-reads.service.ts";
import { InstantEvalRowSourceService } from "../services/instant-eval-row-source.service.ts";
import { InstantEvalRunContextService } from "../services/instant-eval-run-context.service.ts";
import { InstantEvalRunService } from "../services/instant-eval-run.service.ts";
import { InstantEvalSampleService } from "../services/instant-eval-sample.service.ts";
import { InstantEvalSearchRoutingService } from "../services/instant-eval-search-routing.service.ts";
import {
  InstantEvalSpendService,
  type InstantEvalSpendPeers,
} from "../services/instant-eval-spend.service.ts";
import { InstantEvalStatementService } from "../services/instant-eval-statement.service.ts";
import { InstantEvalTraceErasureService } from "../services/instant-eval-trace-erasure.service.ts";
import { InstantEvalTraceProofService } from "../services/instant-eval-trace-proof.service.ts";
import type { InstantEvalBrowserApi } from "../transport/instant-eval.trpc.ts";

/** The project's organization and team, which every judgement's spend is billed against. */
function spendAttributionOf(
  projects: Pick<ProjectApi, "findWithTeam">,
): InstantEvalSpendPeers["findSpendAttribution"] {
  return async ({ projectId }) => {
    const project = await projects.findWithTeam(projectId);

    return project
      ? { organizationId: project.team.organizationId, teamId: project.team.id }
      : undefined;
  };
}

type InstantEvalDependencies = Readonly<{
  featureFlags: typeof FeatureFlagApi;
  /** The query door: every statement is validated, run and extracted by it. */
  analytics: typeof AnalyticsApi;
  /** The plan that decides a run's row cap and whether the budget binds it. */
  plans: typeof EntitlementApi;
  /** The ledger a run's $1 check reads, and the spine a hosted call's spend is filed on. */
  gateway: typeof GatewayApi;
  /** The query door: a filtered shorthand target resolves its trace ids here. */
  traces: typeof TraceApi;
  /** Who pays for a call to LangWatch models: credits or the monthly bill (ADR-252). */
  billing: typeof BillingApi;
  /** Pages organizations for the judge-spend backfill. */
  organizations: typeof OrganizationApi;
  /** The traces:view proof a search classification's facet reads carry. */
  authz: typeof AuthzApi;
  /** The project's Instant Evals column of Default models (ADR-182). */
  modelProviders: typeof ModelProviderApi;
  /** The trace retention every kept result is stamped with (ADR-189 section 4). */
  retention: typeof DataRetentionApi;
}>;

type InstantEvalSetup = FeatureSetup<
  InstantEvalDependencies,
  InstantEvalServerConfig,
  InstantEvalRepositories,
  InstantEvalChannels
>;

export class InstantEvalModule implements InstantEvalApiContract, InstantEvalBrowserApi {
  static readonly contract = InstantEvalApi;
  static readonly dependencies = {
    featureFlags: FeatureFlagApi,
    analytics: AnalyticsApi,
    plans: EntitlementApi,
    gateway: GatewayApi,
    traces: TraceApi,
    billing: BillingApi,
    organizations: OrganizationApi,
    authz: AuthzApi,
    modelProviders: ModelProviderApi,
    retention: DataRetentionApi,
  };
  static readonly config = instantEvalConfig;

  private readonly access: InstantEvalAccessService;
  private readonly optIns: InstantEvalOptInService;
  private readonly budget: InstantEvalFreeBudgetService;
  private readonly classifications: InstantEvalClassifyService;
  private readonly searchClassifications: InstantEvalClassifySearchService;
  private readonly reads: InstantEvalReadsService;
  private readonly runs: InstantEvalRunService;
  private readonly dispatcher: InstantEvalCommandDispatcherService;
  private readonly pipeline: InstantEvalProcessingPipelineDefinition;
  private readonly hostedSpend: InstantEvalSpendService;
  private readonly queries: InstantEvalQueryJudgingService;
  private readonly spendCatchUp: InstantEvalJudgeSpendCatchUpService;
  private readonly traceErasure: InstantEvalTraceErasureService;
  private readonly traceResults: EvalResultsTraceService;
  private readonly monitorResults: EvalResultsMonitorService;

  private constructor(options: {
    access: InstantEvalAccessService;
    optIns: InstantEvalOptInService;
    budget: InstantEvalFreeBudgetService;
    classifications: InstantEvalClassifyService;
    searchClassifications: InstantEvalClassifySearchService;
    reads: InstantEvalReadsService;
    runs: InstantEvalRunService;
    dispatcher: InstantEvalCommandDispatcherService;
    pipeline: InstantEvalProcessingPipelineDefinition;
    hostedSpend: InstantEvalSpendService;
    queries: InstantEvalQueryJudgingService;
    spendCatchUp: InstantEvalJudgeSpendCatchUpService;
    traceErasure: InstantEvalTraceErasureService;
    traceResults: EvalResultsTraceService;
    monitorResults: EvalResultsMonitorService;
  }) {
    this.access = options.access;
    this.optIns = options.optIns;
    this.budget = options.budget;
    this.classifications = options.classifications;
    this.searchClassifications = options.searchClassifications;
    this.reads = options.reads;
    this.runs = options.runs;
    this.dispatcher = options.dispatcher;
    this.pipeline = options.pipeline;
    this.hostedSpend = options.hostedSpend;
    this.queries = options.queries;
    this.spendCatchUp = options.spendCatchUp;
    this.traceErasure = options.traceErasure;
    this.traceResults = options.traceResults;
    this.monitorResults = options.monitorResults;
  }

  static async create(setup: InstantEvalSetup): Promise<InstantEvalModule> {
    const repositories = setup.repositories;
    // A project on its own decision model judges through the leaf with its key (ADR-182).
    const hostedSwitch = InstantEvalModule.hostedSwitchOf(setup);
    // The free allowance is the budget's, made below; asked only once a run is considered.
    const allowance: { budget?: InstantEvalFreeBudgetService } = {};
    const payers = setup.config.isSaas
      ? InstantEvalModule.payersOf(setup, async (organizationId) => {
          if (!allowance.budget) return true;
          const standing = await allowance.budget.standingOfOrganization({ organizationId });
          return standing.allowance === null || standing.allowance.remainingUsd > 0;
        })
      : null;
    const hosted = InstantEvalHostedSwitchJudgeService.create({
      hosted: InstantEvalModule.judgeOf(setup),
      peers: {
        findOrganizationId: (projectId) => setup.channels.projects.findOrganizationId(projectId),
        isHostedOff: (input) => hostedSwitch.isHostedOff(input),
      },
    });
    const judge = InstantEvalDecisionModelJudgeService.create({
      hosted,
      own: setup.channels.judges,
      decisionModels: setup.dependencies.modelProviders,
    });
    setup.resources.own("Instant Evals judge", () => judge.close());

    const { analytics, plans, gateway, traces } = setup.dependencies;
    const { projects } = setup.channels;
    const access = InstantEvalAccessService.create({
      flags: setup.dependencies.featureFlags,
      projects,
      judgesThroughConnect: isInstantEvalJudgedThroughConnect({
        classifier: setup.config.classifier,
        isLangWatchHost: isLangWatchJudgeHost(setup.config),
        isProduction: setup.config.nodeEnvironment === "production",
      }),
      isJudgeConfigured: () => setup.config.classifier !== "null",
      judge,
      hostedPayers: payers,
      // Own models answer to their own flag, never to `release_instant_evals` (ADR-182).
      ownModels: {
        runsOnOwnModel: async ({ projectId }) =>
          (await setup.dependencies.modelProviders.resolveDecisionModel({ projectId })).kind ===
          "own",
      },
      hostedSwitch,
    });
    const optIns = InstantEvalModule.optInsOf({ setup, access });
    const reads = InstantEvalReadsService.create({
      runs: repositories.runs,
      judgments: repositories.judgments,
      judgedResults: EvalResultsUsageService.create({
        results: repositories.evalResults,
        peers: {
          findOrganizationId: (projectId) => setup.channels.projects.findOrganizationId(projectId),
          isReleasedForOrganization: ({ organizationId }) =>
            setup.dependencies.featureFlags.isEnabled(INSTANT_EVAL_RESULTS_FLAG, {
              kind: "organization",
              organizationId,
            }),
        },
      }),
    });
    const results = InstantEvalModule.resultsOf(setup);
    const dispatcher = InstantEvalCommandDispatcherService.create();
    const rowSource = InstantEvalRowSourceService.create({ analytics, access });
    // The extraction half of a judged plan, which is Analytics' own: this module judges the
    // texts it answers with, and states the eval gate Analytics takes from its caller.
    const textSource: InstantEvalTextSource = {
      texts: async (input) =>
        analytics.hydrateLangWatchQLTexts({
          ...input,
          isInstantEvalsEnabled: await access.isEnabled({ projectId: input.project.id }),
        }),
    };
    const cancellations = repositories.cancellations;
    // A hold one process keeps to itself admits the same organization's runs
    // on every other, so a bounded budget refuses a process-local store.
    const isBounded = isInstantEvalBounded(setup.config);
    if (isBounded && setup.tier !== "live") {
      throw new Error(
        "Instant Evals with a bounded free budget (INSTANT_EVAL_BOUNDED, on by default when IS_SAAS) needs a Redis connection for the budget holds, and this process has none; set INSTANT_EVAL_BOUNDED=false to run unbounded",
      );
    }
    const budget = InstantEvalFreeBudgetService.create({
      peers: {
        findOrganizationId: ({ projectId }) => projects.findOrganizationId(projectId),
        // Bounded only while nothing can be charged: usage is charged as it goes.
        isFreePlan: async ({ organizationId }) =>
          payers
            ? !(await payers.canPay(organizationId))
            : (await plans.getActivePlan({ organizationId })).free,
        getSpendTotal: (input) => setup.channels.judges.getSpendTotal(input),
        isOwnDecisionModel: (input) => judge.isOwnDecisionModel(input),
      },
      reservations: repositories.budgetReservations,
      isBounded,
    });
    allowance.budget = budget;
    const gatewayBudget = InstantEvalGatewayBudgetService.create({
      peers: {
        findSpendAttribution: spendAttributionOf(projects),
        checkBudget: (input) => gateway.checkBudget(input),
      },
    });
    const context = InstantEvalRunContextService.create({
      runs: repositories.runs,
      peers: {
        findProjectCaller: (input) => analytics.resolveApiKeyRunCaller(input),
        resolveProjectProtections: (input) => analytics.resolveProjectProtections(input),
        isQueryIdentityAvailable: () => analytics.isLangWatchQLAvailable(),
      },
    });

    // Main's hosted-call recorder: always the spend spine and never a log line, because an
    // unmetered hosted call is usage given away; the caller keeps the spend and retries.
    const hostedSpend = InstantEvalSpendService.create({
      peers: {
        findSpendAttribution: spendAttributionOf(projects),
        recordPricedSpend: async (input) => {
          const { status } = await gateway.recordPricedSpend(input);
          if (status === "unavailable") {
            throw new Error("the gateway spend pipeline is not registered");
          }
        },
      },
    });

    // A query's and a run's spend go through the Instant Evals judge, whose priced fact writes
    // the gateway ledger row (ADR-174 decision 13), under the organization resolved here.
    const judgedSpend = InstantEvalJudgedSpendService.create({
      peers: {
        findOrganizationId: ({ projectId }) => projects.findOrganizationId(projectId),
        judges: setup.channels.judges,
        runs: dispatcher.outcomeCommands(),
        pricing: judge.pricing,
      },
    });
    const searchRouting = InstantEvalSearchRoutingService.create({
      flags: setup.dependencies.featureFlags,
      projects,
      judges: setup.channels.judges,
      ownModels: judge,
    });
    const queries = InstantEvalQueryJudgingService.create({
      rows: InstantEvalJudgeRowsService.create({ judge, results }),
      budget,
      gatewayBudget,
      spend: judgedSpend,
      holdPricing: () => setup.channels.judges.queryHoldPricing(),
      queryTokenBudget: setup.config.queryTokenBudget,
      searchRouting,
      ownModels: judge,
    });

    const classifications = InstantEvalClassifyService.create({ judge });
    return new InstantEvalModule({
      traceErasure: InstantEvalTraceErasureService.create({
        judgments: repositories.judgments,
        results: repositories.evalResults,
      }),
      hostedSpend,
      queries,
      traceResults: EvalResultsTraceService.create({
        results: repositories.evalResults,
        peers: { isReleased: InstantEvalModule.isResultsReleasedOf(setup) },
      }),
      monitorResults: EvalResultsMonitorService.create({
        results: InstantEvalModule.keptResultsOf(setup),
        peers: {
          isReleased: InstantEvalModule.isResultsReleasedOf(setup),
          retentionDaysOf: InstantEvalModule.retentionDaysOf(setup),
        },
      }),
      spendCatchUp: InstantEvalJudgeSpendCatchUpService.create({
        peers: {
          listProjectIds: ({ organizationId }) =>
            projects.listIdsByOrganization({ organizationId }),
          ledger: gateway,
          judges: setup.channels.judges,
        },
      }),
      access,
      optIns,
      budget,
      classifications,
      // The search bar stays on LangWatch's classifier whatever the column says (ADR-182); where
      // LangWatch switched hosted off, that classifier skips and the sentence is not routed.
      searchClassifications: InstantEvalClassifySearchService.create({
        classifications: InstantEvalClassifyService.create({ judge: hosted }),
        peers: {
          isReleased: (input) => access.isReleased(input),
          isPaymentRequired: (input) => access.isPaymentRequired(input),
          traces,
          proofs: InstantEvalTraceProofService.create({ authz: setup.dependencies.authz }),
        },
      }),
      reads,
      runs: InstantEvalRunService.create({
        units: {
          statements: InstantEvalStatementService.create({ analytics, rowSource }),
          creates: InstantEvalCreateService.create({
            runs: repositories.runs,
            commands: dispatcher,
            now: () => nowInstant().epochMilliseconds,
          }),
          estimates: InstantEvalEstimateService.create({
            rowSource,
            textSource,
            judge,
            routing: setup.channels.judges,
          }),
          cancellations: InstantEvalCancelService.create({
            reads,
            commands: dispatcher,
            cancellations,
            now: () => nowInstant().epochMilliseconds,
          }),
          reads,
          samples: InstantEvalSampleService.create({
            judgments: repositories.judgments,
            textSource,
          }),
          budget,
          gatewayBudget,
          proofs: InstantEvalTraceProofService.create({ authz: setup.dependencies.authz }),
          routing: searchRouting,
        },
        peers: {
          compileFilter: (input) => traces.compileLangWatchQLTraceFilter(input),
          selectTraceIds: (input) => traces.findTraceIdsForFilter(input),
          spanAnalyticsFloor: () => traces.getSpanAnalyticsFloor(),
          isEnabled: (input) => access.isEnabled(input),
          isReleased: (input) => access.isReleased(input),
          isPaymentRequired: (input) => access.isPaymentRequired(input),
          isQueryIdentityAvailable: () => analytics.isLangWatchQLAvailable(),
          ensureQueryTenant: (input) => analytics.ensureLwqlKeyMapRow(input),
          resolveCaller: (input) => InstantEvalModule.callerOf({ analytics, ...input }),
          getPlan: async ({ projectId }) => {
            const plan = await plans.getActivePlan({
              organizationId: await projects.getOrganizationId(projectId),
            });

            return { name: plan.name, isFree: plan.free };
          },
        },
      }),
      dispatcher,
      pipeline: InstantEvalProcessingPipelineAdapter.create({
        instantEvalRunStore: InstantEvalRunProjectionStore.create({ runs: repositories.runs }),
        dispatch: {
          executor: InstantEvalModule.executorOf({
            context,
            rowSource,
            textSource,
            judge,
            judgments: InstantEvalKeptResultsService.create({
              traces,
              rows: repositories.judgments,
            }),
            cancellations,
            pageAttempts: repositories.pageAttempts,
            budget,
            gatewayBudget,
            analytics,
            judgedSpend,
            results,
            ownModels: judge,
            routing: setup.channels.judges,
          }),
          commands: () => dispatcher.outcomeCommands(),
        },
        retention: {
          resolve: (tenantId) =>
            setup.dependencies.retention.getResolvedForProject({ projectId: tenantId }),
        },
      }),
    });
  }

  /**
   * Who may run on the hosted service: within the free allowance, or a paid plan, or what billing
   * names as paying for a call to LangWatch models (ADR-252), as the gateway admits those calls.
   */
  private static payersOf(
    setup: InstantEvalSetup,
    hasFreeAllowanceLeft: (organizationId: string) => Promise<boolean>,
  ): InstantEvalPayerService {
    const { plans, billing } = setup.dependencies;
    return InstantEvalPayerService.create({
      peers: {
        isFreePlan: async (organizationId) => (await plans.getActivePlan({ organizationId })).free,
        modelCallPayer: async (organizationId) =>
          (await billing.getModelCallPayer({ organizationId })).payer,
        hasFreeAllowanceLeft,
      },
    });
  }

  /** Whether a project keeps its results (`release_instant_eval_results`). */
  private static isResultsReleasedOf(
    setup: InstantEvalSetup,
  ): (input: { projectId: string }) => Promise<boolean> {
    const { featureFlags } = setup.dependencies;
    const { projects } = setup.channels;
    return async ({ projectId }) => {
      const organizationId = await projects.findOrganizationId(projectId);
      return featureFlags.isEnabled(INSTANT_EVAL_RESULTS_FLAG, {
        kind: "project",
        projectId,
        ...(organizationId === undefined ? {} : { organizationId }),
      });
    };
  }

  /** Recall before judging and keep what was judged, behind `release_instant_eval_results`. */
  private static resultsOf(setup: InstantEvalSetup): EvalResultsRecallService {
    const { modelProviders } = setup.dependencies;
    return EvalResultsRecallService.create({
      results: InstantEvalModule.keptResultsOf(setup),
      peers: {
        isReleased: InstantEvalModule.isResultsReleasedOf(setup),
        judgeModelOf: async ({ projectId, route }) =>
          evalResultsJudgeModelOf(
            instantEvalJudgeModelOf({
              resolution: await modelProviders.resolveDecisionModel({ projectId }),
              route,
            }),
          ),
        retentionDaysOf: InstantEvalModule.retentionDaysOf(setup),
      },
    });
  }

  /** The kept results; a new one is stored only while its trace exists (ADR-217 section 9). */
  private static keptResultsOf({
    repositories: { evalResults },
    dependencies: { traces },
  }: InstantEvalSetup): Pick<EvalResultsRepository, "insert" | "findLatestJudged"> {
    const kept = InstantEvalKeptResultsService.create({ traces, rows: evalResults });
    return {
      insert: (records) => kept.insert(records),
      findLatestJudged: (query) => evalResults.findLatestJudged(query),
    };
  }

  /** The project's trace retention, which every kept result is stamped with (ADR-189 section 4). */
  private static retentionDaysOf(
    setup: InstantEvalSetup,
  ): (input: { projectId: string }) => Promise<number> {
    const { retention } = setup.dependencies;
    return ({ projectId }) =>
      retention.getRetentionDays({
        projectId,
        category: RETENTION_TABLE_CATEGORY_MAP.eval_results,
      });
  }

  /** LangWatch's own switch for its hosted model, read for the project within its organization. */
  private static hostedSwitchOf(setup: InstantEvalSetup): InstantEvalHostedSwitchReader {
    const { featureFlags } = setup.dependencies;
    return {
      isHostedOff: ({ projectId, organizationId }) =>
        featureFlags.isEnabled(INSTANT_EVALS_HOSTED_DISABLED_FLAG, {
          kind: "project",
          projectId,
          organizationId,
        }),
    };
  }

  /** The popover's offer, each peer narrowed to the one question it answers. */
  private static optInsOf({
    setup,
    access,
  }: {
    setup: InstantEvalSetup;
    access: InstantEvalAccessService;
  }): InstantEvalOptInService {
    const { projects, licensing } = setup.channels;

    return InstantEvalOptInService.create({
      peers: {
        findOrganizationId: (projectId) => projects.findOrganizationId(projectId),
        isSaas: () => setup.config.isSaas,
        judgeRoute: async () => {
          const kind = await InstantEvalModule.kindOf(setup);
          return instantEvalJudgeRoute({
            kind,
            isConnectPermitted:
              kind === "connect" && (await licensing.getConnectDeployment()).permitted,
          });
        },
        licenseStateOf: (organizationId) =>
          licensing.getConnectServiceState({ organizationId, service: "instant_evals" }),
        isReleased: (input) => access.isReleased(input),
        isHostedReleased: (input) => access.isHostedReleased(input),
        isPaymentRequired: (input) => access.isPaymentRequired(input),
      },
    });
  }

  /**
   * The identity a run executes as: a member's own, or the project's where the
   * asker is a credential, with that credential's protections either way.
   */
  private static async callerOf({
    analytics,
    projectId,
    actor,
  }: {
    analytics: AnalyticsApi;
    projectId: string;
    actor: InstantEvalActor;
  }): Promise<LangWatchQLRunCaller> {
    if (actor.kind === "member") {
      return analytics.resolveRunCaller({ userId: actor.userId, projectId });
    }

    return {
      project: await analytics.resolveApiKeyRunCaller({ projectId }),
      protections: await analytics.resolveApiKeyProtections({
        projectId,
        credential: actor.credential,
      }),
    };
  }

  /** The three steps the pipeline drives, each its own service. */
  private static executorOf({
    context,
    rowSource,
    textSource,
    judge,
    judgments,
    cancellations,
    pageAttempts,
    budget,
    gatewayBudget,
    analytics,
    judgedSpend,
    results,
    ownModels,
    routing,
  }: {
    context: InstantEvalRunContextService;
    rowSource: InstantEvalRowSourceService;
    textSource: InstantEvalTextSource;
    judge: InstantEvalJudgeChannel;
    judgments: Pick<InstantEvalRepositories["judgments"], "insert">;
    cancellations: InstantEvalCancellationRepository;
    pageAttempts: InstantEvalRepositories["pageAttempts"];
    budget: InstantEvalFreeBudgetService;
    gatewayBudget: InstantEvalGatewayBudgetService;
    analytics: AnalyticsApi;
    judgedSpend: InstantEvalJudgedSpendService;
    results: EvalResultsRecallService;
    ownModels: Pick<
      InstantEvalDecisionModelJudgeService,
      "isOwnDecisionModel" | "isReachableOwnDecisionModel"
    >;
    routing: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  }): InstantEvalRunExecutor {
    const plans = InstantEvalPlanService.create({
      context,
      rowSource,
      textSource,
      keyCaps: { langWatchQLKeyCapFor: (input) => analytics.langWatchQLKeyCapFor(input) },
    });
    const pages = InstantEvalJudgePageService.create({
      context,
      rowSource,
      textSource,
      judge,
      judgments,
      cancellation: cancellations,
      pageAttempts,
      budget,
      results,
      gatewayBudget,
      ownModels,
      routing,
      spend: judgedSpend,
    });
    const finishes = InstantEvalFinishService.create({
      spend: judgedSpend,
      budget,
      pricing: judge.pricing,
    });

    return {
      plan: (input) => plans.plan(input),
      judgePage: (input) => pages.judgePage(input),
      finish: (input) => {
        pages.discardReadAhead({ runId: input.runId });
        return finishes.finish(input);
      },
      billLatePage: (input) => finishes.billLatePage(input),
    };
  }

  /** The spend catch-up for one organization, for its hand-run task (ADR-174 decision 17). */
  copyLedgerSpendToJudge(input: {
    organizationId: string;
    signal?: AbortSignal;
    isDryRun?: boolean;
  }): Promise<InstantEvalJudgeSpendCatchUp> {
    return this.spendCatchUp.copyLedgerSpend(input);
  }

  /** The pipeline this module registers, built once by {@link create}. */
  eventingPipeline(): InstantEvalProcessingPipelineDefinition {
    return this.pipeline;
  }

  /** Binds the built pipeline's own senders; every write goes through them. */
  connectCommands(commands: Readonly<Record<string, unknown>>): void {
    this.dispatcher.connect(commands);
  }

  /** instant_eval_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline(): InstantEvalTraceErasurePipeline {
    return this.traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<InstantEvalTraceErasurePipeline>): void {
    this.traceErasure.connect(commands);
  }

  /**
   * The judge `instantEvalJudgeKind` names; `none` skips every question, refusing none. Where the
   * key decides, the choice waits for the first call: the key is the Instant Evals judge's.
   */
  private static judgeOf(setup: InstantEvalSetup): InstantEvalJudgeChannel {
    const { classifier } = setup.config;
    const isProduction = setup.config.nodeEnvironment === "production";
    const connect = () =>
      InstantEvalConnectJudgeService.create({
        licensing: setup.channels.licensing,
        projects: setup.channels.projects,
      });
    if (isInstantEvalJudgeChosenOnFirstCall({ classifier })) {
      const { judges } = setup.channels;
      return InstantEvalJudgeChoiceService.create({
        choose: async () => {
          const kind = await InstantEvalModule.kindOf(setup);
          return kind === "cloud" ? InstantEvalCloudJudgeService.create({ judges }) : connect();
        },
      });
    }
    const kind = instantEvalJudgeKind({ classifier, hasCloudKey: false, isProduction });
    if (kind === "none") return MemoryInstantEvalJudgeChannel.create();
    if (kind === "memory") return DeterministicInstantEvalJudgeChannel.create();
    return connect();
  }

  /** The kind the judge resolves to; only a key-decided setting asks the Instant Evals judge. */
  private static async kindOf(setup: InstantEvalSetup): Promise<InstantEvalJudgeKind> {
    const { classifier } = setup.config;
    const hasCloudKey =
      isInstantEvalJudgeChosenOnFirstCall({ classifier }) &&
      (await setup.channels.judges.isClassifierConfigured());
    return instantEvalJudgeKind({
      classifier,
      hasCloudKey,
      isProduction: setup.config.nodeEnvironment === "production",
    });
  }

  async isEnabled(input: { projectId: string }): Promise<boolean> {
    return this.access.isEnabled(input);
  }

  async isReleased(input: { projectId: string }): Promise<boolean> {
    return this.access.isReleased(input);
  }

  getOptInAccess(input: { projectId: string }): Promise<InstantEvalOptInAccess> {
    return this.optIns.getAccess(input);
  }

  getSelfHostedJudgeAccess(input: { organizationId: string }): Promise<SelfHostedJudgeAccess> {
    return this.optIns.getSelfHostedJudgeAccess(input);
  }

  getFreeAllowance(input: { organizationId: string }): Promise<InstantEvalFreeAllowance> {
    return this.budget.standingOfOrganization(input);
  }

  instantEvals(): InstantEvalApiContract {
    return this;
  }

  estimateExplorerRun(input: {
    request: ExplorerInstantEvalRunInput;
    userId: string;
  }): Promise<InstantEvalEstimateWire> {
    return this.estimateRun({
      projectId: input.request.projectId,
      actor: { kind: "member", userId: input.userId },
      input: toExplorerRunInput(input.request),
    });
  }

  async startExplorerRun(input: {
    request: ExplorerInstantEvalRunInput;
    userId: string;
  }): Promise<ExplorerInstantEvalProgress> {
    const run = await this.createRun({
      projectId: input.request.projectId,
      actor: { kind: "member", userId: input.userId },
      input: toExplorerRunInput(input.request),
    });

    return toExplorerRunProgress(run);
  }

  async cancelExplorerRun(input: {
    projectId: string;
    runId: string;
    requestedByUserId: string;
  }): Promise<ExplorerInstantEvalProgress> {
    return toExplorerRunProgress(await this.cancelRun(input));
  }

  async getExplorerRun(input: {
    projectId: string;
    runId: string;
  }): Promise<ExplorerInstantEvalProgress> {
    return toExplorerRunProgress(await this.getRun(input));
  }

  async findRuns(input: {
    projectId: string;
    limit: number;
    before?: Instant;
    beforeId?: string;
  }): Promise<InstantEvalRunWire[]> {
    const rows = await this.runs.findRuns(input);
    return rows.map(toInstantEvalRunWire);
  }

  async getRun(input: { projectId: string; runId: string }): Promise<InstantEvalRunWire> {
    return toInstantEvalRunWire(await this.runs.getRun(input));
  }

  async getResultsPage(input: {
    projectId: string;
    runId: string;
    limit: number;
    questionId?: string;
    isMatched?: boolean;
    status?: InstantEvalJudgmentStatus;
    cursor?: string;
  }): Promise<InstantEvalResultsWire> {
    const page = await this.runs.getResultsPage(input);
    return {
      judgments: page.judgments.map(toInstantEvalJudgmentWire),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
    };
  }

  async createRun(input: {
    projectId: string;
    actor: InstantEvalActor;
    input: InstantEvalRunInput;
  }): Promise<InstantEvalRunWire> {
    return toInstantEvalRunWire(await this.runs.createRun(input));
  }

  async estimateRun(input: {
    projectId: string;
    actor: InstantEvalActor;
    input: InstantEvalRunInput;
  }): Promise<InstantEvalEstimateWire> {
    return toInstantEvalEstimateWire(await this.runs.estimateRun(input));
  }

  async cancelRun(input: {
    projectId: string;
    runId: string;
    requestedByUserId?: string;
  }): Promise<InstantEvalRunWire> {
    return toInstantEvalRunWire(await this.runs.cancelRun(input));
  }

  async getSample(input: {
    projectId: string;
    actor: InstantEvalActor;
    runId: string;
    rows: number;
  }): Promise<InstantEvalSampleWire> {
    const sample = await this.runs.getSample(input);

    return {
      rows: [...sample.rows],
      judgments: sample.judgments.map(toInstantEvalJudgmentWire),
    };
  }

  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<InstantEvalUsageCount> {
    return this.reads.countUsage(input);
  }

  /** A trace's kept results for its drawer (ADR-189 section 3); empty with the flag off. */
  findResultsByTrace(input: {
    projectId: string;
    traceId: string;
    occurredFrom: number;
    occurredUntil: number;
  }): Promise<InstantEvalTraceResultWire[]> {
    return this.traceResults.findResultsByTrace(input);
  }

  /** A monitor's kept verdict for its judgment (ADR-189 section 5); empty with the flag off. */
  findMonitorJudgments(input: InstantEvalMonitorJudgment): Promise<InstantEvalVerdict[]> {
    return this.monitorResults.findJudgments(input);
  }

  /** Keeps what the judge answered a monitor (ADR-189 section 5); nothing with the flag off. */
  keepMonitorJudgment(
    input: InstantEvalMonitorJudgment & { judgement: InstantEvalMonitorJudgementAnswer },
  ): Promise<void> {
    return this.monitorResults.keep(input);
  }

  findDailyRunCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<InstantEvalDailyRunCount[]> {
    return this.reads.findDailyRunCounts(input);
  }

  async findRunProgress(input: {
    projectId: string;
    runIds: readonly string[];
  }): Promise<InstantEvalRunProgress[]> {
    return this.reads.findRunProgress(input);
  }

  classifySearch(
    input: ExplorerSearchClassificationInput & { actor: Actor },
  ): Promise<ExplorerSearchClassification> {
    return this.searchClassifications.classifySearch(input);
  }

  async classify(input: {
    projectId: string;
    organizationId?: string;
    text: string;
    questions: readonly InstantEvalQuestion[];
    signal?: AbortSignal;
    onLateSpend?: (spend: InstantEvalLateSpend) => void;
  }): Promise<InstantEvalJudgement> {
    return this.classifications.classify(input);
  }

  judgeQuery(input: InstantEvalQueryJudgingInput): Promise<InstantEvalQueryJudging> {
    return this.queries.judgeQuery(input);
  }

  getJudgeLimits(): InstantEvalClassifierLimits {
    return this.classifications.getJudgeLimits();
  }

  priceOf(input: { inputTokens: number; costNanoUsd?: number }): {
    costUsd: number;
    priceUsd: number;
  } {
    return this.classifications.priceOf(input);
  }

  recordSpendForHostedCalls(input: {
    projectId: string;
    virtualKeyId: string;
    inputTokens: number;
    requests: number;
    costUsd: number;
    priceUsd: number;
    occurredAt: Instant;
    batchId?: string;
  }): Promise<void> {
    return this.hostedSpend.recordSpend(input);
  }
}
