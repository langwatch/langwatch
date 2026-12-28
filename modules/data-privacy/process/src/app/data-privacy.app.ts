import { AuthzApi } from "@langwatch/authz-contract";
import { ConfigParseError } from "@langwatch/config";
import {
  DATA_PRIVACY_PRESIDIO_TIMEOUT_MS,
  DataPrivacyApi,
  type DataPrivacyCallerInput,
  type DataPrivacyConfig,
  dataPrivacyConfig,
  type DataPrivacyLogRecord,
  type DataPrivacyMetricAttributes,
  type DataPrivacyOptionalCallerInput,
  type DataPrivacyOrganizationScopeTarget,
  type DataPrivacyPaidPiiInput,
  type DataPrivacyPiiRedactionLevel,
  type DataPrivacyPolicy,
  type DataPrivacyScope,
  type DataPrivacyScopeTarget,
  type DataPrivacyServerConfig,
  type DataPrivacySnapshot,
  isGoogleDlpDisabled,
  type PiiCallInput,
  type PiiCheckTerms,
  type PiiCheckTermsWrite,
  type PiiModelScope,
  type PiiModelKeptFree,
  type PiiModelKeptFreeWrite,
  type PiiModelScopeWrite,
  type PiiDetection,
  type PiiReadAroundEstimate,
  type PiiRedaction,
  type PiiEvaluationOnModel,
  type PiiEvaluationAccess,
  type PiiEvaluationOnModelInput,
  type PiiLocalEvaluation,
  type PiiLocalEvaluationInput,
  type PrivacyPolicyRequestMemo,
  type ResolvedDataPrivacy,
  type SpanContentDropResult,
} from "@langwatch/data-privacy-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTenantId, type EventingCommands, type ProcessStore } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";
import type { FeatureSetup } from "@langwatch/process";
import {
  apiKeyPepper,
  credentialsSecret,
  intoKeyPepper,
  type ScopedSecrets,
  sessionSecret,
} from "@langwatch/secrets";
import { nowInstant } from "@langwatch/time";

import type { DataPrivacyChannels } from "../channels/data-privacy.channels.ts";
import { googleApplicationCredentials } from "../channels/google-dlp.channel.ts";
import {
  buildDataPrivacyFactsPipeline,
  type DataPrivacyFactsPipeline,
} from "../eventing/data-privacy-facts.pipeline.ts";
import { OutboxPiiRedactionSpend } from "../eventing/pii-redaction-spend.intent.ts";
import {
  buildPiiRedactionSpendPipeline,
  type PiiRedactionSpendPipeline,
} from "../eventing/pii-redaction-spend.pipeline.ts";
import type { DataPrivacyRepositories } from "../repositories/data-privacy.repositories.ts";
import type { PiiRedactionSpendTotalRepository } from "../repositories/pii-redaction-spend-total.repository.ts";
import { piiPieceAnswerKey } from "../rules/pii-piece-answers.rules.ts";
import { PII_REDACTION_MODEL_TIMEOUT_MS } from "../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../rules/pii-redaction-spend.rules.ts";
import { ContentDropPolicyService } from "../services/content-drop-policy.service.ts";
import { ContentDropRulesService } from "../services/content-drop-rules.service.ts";
import { DataPrivacyPermissionsService } from "../services/data-privacy-permissions.service.ts";
import { DataPrivacyProjectScopeService } from "../services/data-privacy-project-scope.service.ts";
import { DataPrivacyRuleWriteService } from "../services/data-privacy-rule-write.service.ts";
import { DataPrivacyScopeAuthorizationService } from "../services/data-privacy-scope-authorization.service.ts";
import { DataPrivacySnapshotService } from "../services/data-privacy-snapshot.service.ts";
import { DataPrivacyService } from "../services/data-privacy.service.ts";
import { GoogleDlpRedactionService } from "../services/google-dlp-redaction.service.ts";
import { OtlpRecordContentDropService } from "../services/otlp-record-content-drop.service.ts";
import { OtlpSpanContentDropService } from "../services/otlp-span-content-drop.service.ts";
import { OtlpSpanPiiRedactionService } from "../services/otlp-span-pii-redaction.service.ts";
import { PiiAnalysisMetricsOtelService } from "../services/pii-analysis-metrics-otel.service.ts";
import { PiiAnalysisService } from "../services/pii-analysis.service.ts";
import { PiiCheckNoticesService } from "../services/pii-check-notices.service.ts";
import { PiiCheckPayerService } from "../services/pii-check-payer.service.ts";
import { PiiCheckTermsService } from "../services/pii-check-terms.service.ts";
import { PiiDailySpendService } from "../services/pii-daily-spend.service.ts";
import { PiiGatewayCallService } from "../services/pii-gateway-call.service.ts";
import { PiiLocalCheckService } from "../services/pii-local-check.service.ts";
import { PiiModelFinancingService } from "../services/pii-model-financing.service.ts";
import { PiiNamesPriceService } from "../services/pii-names-price.service.ts";
import { PiiPatternCacheService } from "../services/pii-pattern-cache.service.ts";
import { PiiPieceAnswersService } from "../services/pii-piece-answers.service.ts";
import { PiiReadAroundCountService } from "../services/pii-read-around-count.service.ts";
import { PiiReadAroundRedactionService } from "../services/pii-read-around-redaction.service.ts";
import { PiiReadAroundService } from "../services/pii-read-around.service.ts";
import { PiiRedactionModelAcceptanceService } from "../services/pii-redaction-model-acceptance.service.ts";
import { PiiRedactionModelService } from "../services/pii-redaction-model.service.ts";
import { PiiRedactionOutcomeTallyService } from "../services/pii-redaction-outcome-tally.service.ts";
import { PiiRedactionPayerService } from "../services/pii-redaction-payer.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../services/pii-redaction-policy.service.ts";
import {
  PiiRedactionSpendService,
  PiiRedactionSpendNotConnectedError,
} from "../services/pii-redaction-spend.service.ts";
import { PiiStrictFreeAllowanceService } from "../services/pii-strict-free-allowance.service.ts";
import { PiiWindowAnswersService } from "../services/pii-window-answers.service.ts";
import { PresidioRedactionService } from "../services/presidio-redaction.service.ts";

/** The spend pipeline's halves: bound when eventing registers it, before any redaction. */
type SpendBinding = {
  commands: EventingCommands<PiiRedactionSpendPipeline> | undefined;
  outbox: OutboxPiiRedactionSpend | undefined;
};

/** A project's place in the organization chain, plus the name it renders under. */
export type DataPrivacyProjectLineage = Readonly<{
  projectId: string;
  name: string;
  teamId: string | null;
  organizationId: string | null;
  organizationName: string | null;
}>;

/** One organization's scope targets, as the settings page lists them. */
export type DataPrivacyOrganizationDirectory = Readonly<{
  /** The organization's own name, for a page read with no project to carry it. */
  organizationName?: string | null;
  /** Archived departments stay in the list so existing rules keep a name. */
  departments: readonly { id: string; name: string; archived: boolean }[];
  teams: readonly { id: string; name: string }[];
  projects: readonly { id: string; name: string; teamId: string }[];
  /** The custom RBAC groups a `restrict` rule may name as its audience. */
  groups: readonly { id: string; name: string }[];
}>;

/**
 * Organization lineage for privacy rules: read-only members for naming scope
 * targets, avoiding write graphs or authz services.
 */
export interface DataPrivacyDirectoryReader {
  /** The project the settings page was opened from, or null when there is none. */
  findProjectLineage(input: { projectId: string }): Promise<DataPrivacyProjectLineage | null>;

  findOrganizationDirectory(input: {
    organizationId: string;
  }): Promise<DataPrivacyOrganizationDirectory>;

  /**
   * The organization that owns a scope target, or null when it doesn't
   * exist. The anchor every gate on a scope-targeted mutation checks
   * against — NOT a caller-supplied project id, which could name a different organization.
   */
  findScopeOrganizationId(input: { scope: DataPrivacyScope }): Promise<string | null>;
}

type DataPrivacySetup = FeatureSetup<
  typeof DataPrivacyModule.dependencies,
  DataPrivacyServerConfig,
  DataPrivacyRepositories,
  DataPrivacyChannels
>;

/** Applies a closure to the resolved credential without handing the value out. */
type GoogleCredentialsUse = <Out>(build: (credential: string | undefined) => Out) => Out;

/** The request-id key, or why none is needed: a deployment naming no model prices no call. */
type RequestIdKey = { kind: "keyed"; key: Uint8Array } | { kind: "no-model" };

/** Refuses the boot when the model is named and no key pepper is set (ADR-201). */
async function getRequestIdKey({
  secrets,
  config,
}: {
  secrets: ScopedSecrets;
  config: DataPrivacyServerConfig;
}): Promise<RequestIdKey> {
  // The key is built inside the closure; the pepper itself never leaves it.
  const key = await intoKeyPepper(secrets, (pepper) =>
    pepper === void 0 ? void 0 : piiRedactionRequestIdKey(pepper),
  );
  if (key !== void 0) return { kind: "keyed", key };
  if (!config.piiRedactionModelEndpoint) return { kind: "no-model" };
  throw new ConfigParseError([
    "data-privacy.requestIdKey ← API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET: none is set, and PII_REDACTION_MODEL_ENDPOINT is",
  ]);
}

/** The one public object of the scoped privacy rules. */
export class DataPrivacyModule implements DataPrivacyApi {
  static readonly contract = DataPrivacyApi;
  static readonly dependencies = {
    featureFlags: FeatureFlagApi,
    permissions: AuthzApi,
    entitlements: EntitlementApi,
    /** Keeps an organization admin's acceptance of the PII Redaction Model's price (ADR-201). */
    organizations: OrganizationApi,
    /** Who pays for a priced Strict check once prepaid credits are released (ADR-250). */
    billing: BillingApi,
  };
  static readonly config = dataPrivacyConfig;
  static readonly secrets = {
    /** The DLP service account's key; model-provider's Vertex dispatch borrows it. */
    googleApplicationCredentials,
    /** The request-id key's pepper, first set wins, as api-key's chain (ADR-201). */
    requestIdKey: apiKeyPepper,
    requestIdKeyFallback: credentialsSecret,
    requestIdKeyLastFallback: sessionSecret,
  } as const;

  #privacy: DataPrivacyService;
  #redaction: OtlpSpanPiiRedactionService;
  #snapshots: DataPrivacySnapshotService;
  #financing: PiiModelFinancingService;
  #ruleWrites: DataPrivacyRuleWriteService;
  #contentDrop: ContentDropPolicyService;
  #spanContentDrop: OtlpSpanContentDropService;
  #recordContentDrop: OtlpRecordContentDropService;
  #checkTerms: PiiCheckTermsService;
  #gatewayCalls: PiiGatewayCallService;
  #piiModel: PiiRedactionModelService;
  readonly #piiLocalCheck = PiiLocalCheckService.create();
  #googleCredentials: GoogleCredentialsUse;
  readonly #spend: PiiRedactionSpendService;
  readonly #spendBinding: SpendBinding;
  readonly #outcomes: PiiRedactionOutcomeTallyService;
  readonly #allowance: PiiStrictFreeAllowanceService;
  readonly #spendTotals: PiiRedactionSpendTotalRepository;
  readonly #dropRules: ContentDropRulesService;
  readonly #readAroundCounts: PiiReadAroundCountService;

  private constructor(services: {
    privacy: DataPrivacyService;
    redaction: OtlpSpanPiiRedactionService;
    snapshots: DataPrivacySnapshotService;
    financing: PiiModelFinancingService;
    ruleWrites: DataPrivacyRuleWriteService;
    contentDrop: ContentDropPolicyService;
    spanContentDrop: OtlpSpanContentDropService;
    recordContentDrop: OtlpRecordContentDropService;
    checkTerms: PiiCheckTermsService;
    gatewayCalls: PiiGatewayCallService;
    piiModel: PiiRedactionModelService;
    googleCredentials: GoogleCredentialsUse;
    spend: PiiRedactionSpendService;
    spendBinding: SpendBinding;
    outcomes: PiiRedactionOutcomeTallyService;
    allowance: PiiStrictFreeAllowanceService;
    spendTotals: PiiRedactionSpendTotalRepository;
    dropRules: ContentDropRulesService;
    readAroundCounts: PiiReadAroundCountService;
  }) {
    this.#privacy = services.privacy;
    this.#redaction = services.redaction;
    this.#snapshots = services.snapshots;
    this.#financing = services.financing;
    this.#ruleWrites = services.ruleWrites;
    this.#contentDrop = services.contentDrop;
    this.#spanContentDrop = services.spanContentDrop;
    this.#recordContentDrop = services.recordContentDrop;
    this.#checkTerms = services.checkTerms;
    this.#gatewayCalls = services.gatewayCalls;
    this.#piiModel = services.piiModel;
    this.#googleCredentials = services.googleCredentials;
    this.#spend = services.spend;
    this.#spendBinding = services.spendBinding;
    this.#outcomes = services.outcomes;
    this.#allowance = services.allowance;
    this.#spendTotals = services.spendTotals;
    this.#dropRules = services.dropRules;
    this.#readAroundCounts = services.readAroundCounts;
  }

  static async create({
    repositories,
    channels,
    dependencies,
    config,
    secrets,
    resources,
  }: DataPrivacySetup): Promise<DataPrivacyModule> {
    const googleCredentials = await secrets.into(
      DataPrivacyModule.secrets.googleApplicationCredentials,
      (credential): GoogleCredentialsUse =>
        (build) =>
          build(credential),
    );
    const outcomes = PiiRedactionOutcomeTallyService.create({ repository: repositories.outcomes });
    resources.own("PII redaction outcome tally", () => outcomes.close());
    const metrics = PiiAnalysisMetricsOtelService.create({ outcomes });
    const presidio = PresidioRedactionService.create({
      presidio: channels.presidio,
      metrics,
      timeoutMs: DATA_PRIVACY_PRESIDIO_TIMEOUT_MS,
    });
    const projectScopes = DataPrivacyProjectScopeService.create({
      repository: repositories.projectScopes,
    });
    const spendBinding: SpendBinding = { commands: void 0, outbox: void 0 };
    const allowance = PiiStrictFreeAllowanceService.create({
      usageBilling: repositories.usageBilling,
      spendTotals: repositories.spendTotals,
      featureFlags: dependencies.featureFlags,
      selfHosted: !config.isSaas,
    });
    const requestIdKey = await getRequestIdKey({ secrets, config });
    const spend = PiiRedactionSpendService.create({
      requestIdKey: requestIdKey.kind === "keyed" ? requestIdKey.key : void 0,
      recordSpendPriced: async (fact) => {
        if (!spendBinding.commands) {
          throw new PiiRedactionSpendNotConnectedError(
            "the PII redaction spend pipeline is not connected",
          );
        }
        // A charge already owed, one group per organization: the backlog bound never refuses it.
        await spendBinding.commands.recordSpendPriced.send(fact, { exemptFromBacklogBound: true });
      },
      outbox: {
        keep: async (input) => {
          if (!spendBinding.outbox) {
            throw new PiiRedactionSpendNotConnectedError(
              "the PII redaction spend outbox is not connected",
            );
          }
          await spendBinding.outbox.keep(input);
        },
      },
      // Self-hosted, every call is unpriced and none is LangWatch's to pay.
      recordFreeCall: config.isSaas ? (call) => outcomes.recordFreeCall(call) : void 0,
    });
    // Its calls, durations and outcomes carry its own method and evaluator labels, so
    // Presidio's series stay Presidio's.
    const piiModelCalls = PresidioRedactionService.create({
      presidio: channels.piiRedactionModel,
      metrics,
      timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
      method: "pii_redaction_model",
    });
    // Keyed like the request ids, by a key of its own: no key pepper keeps no answer.
    const pieceAnswerKey = await intoKeyPepper(secrets, (pepper) =>
      pepper === void 0 ? void 0 : piiPieceAnswerKey(pepper),
    );
    const keptAnswers = {
      repository: repositories.pieceAnswers,
      key: pieceAnswerKey,
      model: config.piiRedactionModelEndpoint ?? "",
      metrics,
    };
    const pieceAnswers = PiiPieceAnswersService.create(keptAnswers);
    // One payer read a minute per organization, shared by traces and the /v1/pii door.
    const payers = PiiRedactionPayerService.create({
      featureFlags: dependencies.featureFlags,
      billing: dependencies.billing,
    });
    const privacy = DataPrivacyService.create({
      repository: repositories.policies,
      scopes: projectScopes,
      lineage: dependencies.permissions,
      departments: repositories.directory,
      apiKeys: channels.apiKeys,
    });
    const permissions = DataPrivacyPermissionsService.create({ authz: dependencies.permissions });
    const acceptance = PiiRedactionModelAcceptanceService.create({
      organizations: dependencies.organizations,
    });
    const checkTerms = PiiCheckTermsService.create({
      organizations: dependencies.organizations,
      repository: repositories.financing,
      usage: repositories.outcomes,
      scopes: projectScopes,
      permissions,
      entitlements: dependencies.entitlements,
      billing: dependencies.billing,
      notices: PiiCheckNoticesService.create({
        repository: repositories.financing,
        billing: dependencies.billing,
        recordNoticed: async (fact) => {
          if (!spendBinding.commands) {
            throw new PiiRedactionSpendNotConnectedError(
              "the PII redaction spend pipeline is not connected",
            );
          }
          await spendBinding.commands.recordChecksMaximumNoticed.send(fact);
        },
      }),
      selfHosted: !config.isSaas,
    });
    // One state read a minute per organization, shared by traces and the checks' payer.
    const financing = PiiModelFinancingService.create({
      repository: repositories.financing,
      usage: repositories.outcomes,
      featureFlags: dependencies.featureFlags,
      billing: dependencies.billing,
      acceptance,
      checkTerms,
      permissions,
      rules: privacy,
      entitlements: dependencies.entitlements,
      selfHosted: !config.isSaas,
    });
    // One read a minute per organization, shared by evaluators, guardrails and /v1/pii.
    const checkPayers = PiiCheckPayerService.create({
      featureFlags: dependencies.featureFlags,
      financing,
      acceptance,
      billing: dependencies.billing,
      terms: checkTerms,
    });
    const piiModel = PiiRedactionModelService.create({
      model: piiModelCalls,
      pieceAnswers,
      featureFlags: dependencies.featureFlags,
      organizations: dependencies.organizations,
      scopes: projectScopes,
      selfHosted: !config.isSaas,
      entitlements: dependencies.entitlements,
      allowance,
      payers,
      financing,
      checkPayers,
      spend,
      metrics,
    });
    const analysis = PiiAnalysisService.create({
      presidio,
      model: piiModel,
      metrics,
      featureFlags: dependencies.featureFlags,
      dlp: GoogleDlpRedactionService.create({
        dlp: channels.dlp,
        disabled: isGoogleDlpDisabled({ config }),
        metrics,
      }),
    });
    const { compile } = PiiPatternCacheService.create();
    const readAroundCounts = PiiReadAroundCountService.create({
      counts: repositories.readAroundCounts,
      compile,
    });
    const readAround = PiiReadAroundRedactionService.create({
      finder: PiiReadAroundService.create({
        reader: piiModel.stretches,
        answers: PiiWindowAnswersService.create(keptAnswers),
        spend: PiiDailySpendService.create({ spend: repositories.dailySpend }),
        compile,
      }),
      counts: readAroundCounts,
      model: piiModel.stretches,
      spend,
    });
    return new DataPrivacyModule({
      privacy,
      redaction: OtlpSpanPiiRedactionService.create({
        transport: analysis,
        isProduction: config.nodeEnvironment === "production",
        piiRedactionMaxAttributeLength: DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
        nativePolicyEnforced: config.enforcement !== "off",
        dataPrivacy: privacy,
        featureFlags: dependencies.featureFlags,
        readAround,
      }),
      snapshots: DataPrivacySnapshotService.create({
        policies: privacy,
        directory: repositories.directory,
        scopes: projectScopes,
        permissions,
        apiKeys: channels.apiKeys,
        acceptance,
        allowance,
        financing,
      }),
      financing,
      ruleWrites: DataPrivacyRuleWriteService.create({
        rules: privacy,
        scopeAuthorization: DataPrivacyScopeAuthorizationService.create({
          directory: repositories.directory,
          permissions,
        }),
        permissions,
        scopes: projectScopes,
        financing,
        namesPrice: PiiNamesPriceService.create({
          rules: privacy,
          acceptance,
          financing,
          billing: dependencies.billing,
          featureFlags: dependencies.featureFlags,
          selfHosted: !config.isSaas,
        }),
        isReadAroundStaffOnly: config.isSaas,
      }),
      contentDrop: ContentDropPolicyService.create(),
      spanContentDrop: OtlpSpanContentDropService.create({
        dataPrivacy: privacy,
        nativePolicyEnforced: config.enforcement !== "off",
      }),
      recordContentDrop: OtlpRecordContentDropService.create({
        dataPrivacy: privacy,
        nativePolicyEnforced: config.enforcement !== "off",
      }),
      checkTerms,
      gatewayCalls: PiiGatewayCallService.create({
        model: piiModelCalls,
        acceptance,
        featureFlags: dependencies.featureFlags,
        selfHosted: !config.isSaas,
        payers,
        checkPayers,
        outcomes,
        spend,
        allowance,
        now: () => nowInstant().epochMilliseconds,
      }),
      piiModel,
      googleCredentials,
      spend,
      spendBinding,
      outcomes,
      allowance,
      spendTotals: repositories.spendTotals,
      dropRules: ContentDropRulesService.create({
        policies: repositories.policies,
        scopes: projectScopes,
      }),
      readAroundCounts,
    });
  }

  spendPipeline(): PiiRedactionSpendPipeline {
    return buildPiiRedactionSpendPipeline({
      spendTotals: this.#spendTotals,
      spend: this.#spend,
      pruneRecorded: async () => {
        await this.#spendBinding.outbox?.pruneRecorded();
      },
    });
  }

  /** Folds billing's usage-billed fact for the Strict free allowance (ADR 002). */
  factsPipeline(): DataPrivacyFactsPipeline {
    return buildDataPrivacyFactsPipeline({ allowance: this.#allowance });
  }

  /** Binds the spend pipeline's own senders; every priced model call goes through them. */
  connectSpendCommands(commands: EventingCommands<PiiRedactionSpendPipeline>): void {
    this.#spendBinding.commands = commands;
  }

  /** Binds the outbox that keeps a priced fact the queue did not take (ADR-250 decision 10). */
  connectSpendOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents" | "deleteDispatchedBefore">;
  }): void {
    this.#spendBinding.outbox = OutboxPiiRedactionSpend.create(processStore);
  }

  intoGoogleApplicationCredentials<Out>(build: (credential: string | undefined) => Out): Out {
    return this.#googleCredentials(build);
  }

  getResolvedForProject(input: { projectId: string }): Promise<ResolvedDataPrivacy> {
    return this.#privacy.getResolvedForProject(input);
  }

  getResolvedForProjects(input: {
    projectIds: readonly string[];
    memo?: PrivacyPolicyRequestMemo;
  }): Promise<ResolvedDataPrivacy> {
    return this.#privacy.getResolvedForProjects(input);
  }

  listOrganizationRules(input: { organizationId: string }): Promise<DataPrivacyPolicy[]> {
    return this.#privacy.listOrganizationRules(input);
  }

  setForScope(input: {
    organizationId: string;
    scope: DataPrivacyScope;
    personalOnly: boolean;
    config: DataPrivacyConfig;
  }): Promise<DataPrivacyPolicy> {
    // No caller is asked here, so it keeps the keys the rule names and adds none (ADR-208).
    return this.#privacy.setForScope({ ...input, mayNameNewKeys: false });
  }

  removeForScope(input: {
    organizationId: string;
    scope: DataPrivacyScope;
    personalOnly: boolean;
  }): Promise<void> {
    return this.#privacy.removeForScope(input);
  }

  getPiiRedactionLevel(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel> {
    return this.#privacy.getPiiRedactionLevel(input);
  }

  setPiiRedactionLevel(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    return this.#ruleWrites.setPiiRedactionLevel(input);
  }

  assertPiiRedactionLevelSettable(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    return this.#ruleWrites.assertPiiRedactionLevelSettable(input);
  }

  getPiiModelScope(input: { organizationId: string; projectId: string }): Promise<PiiModelScope> {
    return this.#privacy.getPiiModelScope(input);
  }

  setPiiModelScope(input: PiiModelScopeWrite): Promise<PiiModelScope> {
    return this.#privacy.setPiiModelScope(input);
  }

  async findPiiReadAroundEstimates(input: {
    organizationId: string;
    projectId: string;
    days: number;
  }): Promise<PiiReadAroundEstimate[]> {
    const { organizationId, projectId, days } = input;
    await this.#privacy.assertProjectIn({ organizationId, projectId });
    return this.#readAroundCounts.findEstimates({ projectId, days });
  }

  setPiiModelKeptFree(input: PiiModelKeptFreeWrite): Promise<PiiModelKeptFree> {
    return this.#financing.setKeptFree(input);
  }

  setPiiCheckTerms(input: PiiCheckTermsWrite): Promise<PiiCheckTerms> {
    return this.#checkTerms.set(input);
  }

  acceptPiiChecksPrice(input: { projectId: string; userId: string | null }): Promise<void> {
    return this.#checkTerms.accept(input);
  }

  getPiiCheckTerms(input: { projectId: string }): Promise<PiiCheckTerms> {
    return this.#checkTerms.describe(input);
  }

  isPiiCheckLeftOn(input: { projectId: string }): Promise<boolean> {
    return this.#checkTerms.isLeftOn(input);
  }

  getSnapshot(input: { projectId: string } & DataPrivacyCallerInput): Promise<DataPrivacySnapshot> {
    return this.#snapshots.getSnapshot({ userId: input.userId, projectId: input.projectId });
  }

  setScopeRule(
    input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy> {
    return this.#ruleWrites.setScopeRule(input);
  }

  removeScopeRule(
    input: DataPrivacyScopeTarget & DataPrivacyCallerInput & DataPrivacyPaidPiiInput,
  ): Promise<void> {
    return this.#ruleWrites.removeScopeRule(input);
  }

  getOrganizationSnapshot(
    input: { organizationId: string } & DataPrivacyCallerInput,
  ): Promise<DataPrivacySnapshot> {
    return this.#snapshots.getOrganizationSnapshot({
      userId: input.userId,
      organizationId: input.organizationId,
    });
  }

  setOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget & {
      config: DataPrivacyConfig;
    } & DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy> {
    return this.#ruleWrites.setOrganizationScopeRule(input);
  }

  removeOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget &
      DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<void> {
    return this.#ruleWrites.removeOrganizationScopeRule(input);
  }

  acceptPiiRedactionModel(
    input: { organizationId: string } & DataPrivacyCallerInput,
  ): Promise<void> {
    return this.#financing.acceptPrice({
      organizationId: input.organizationId,
      userId: input.userId,
    });
  }

  detectPii(input: PiiCallInput): Promise<PiiDetection> {
    return this.#gatewayCalls.detect(input);
  }

  redactPii(input: PiiCallInput): Promise<PiiRedaction> {
    return this.#gatewayCalls.redact(input);
  }

  async dropsAnyContent(input: { projectId: string }): Promise<boolean> {
    return this.#contentDrop.dropsAnyContent(await this.#privacy.getResolvedForProject(input));
  }

  findOrganizationsDroppingContent: DataPrivacyApi["findOrganizationsDroppingContent"] = (input) =>
    this.#dropRules.findOrganizationsDroppingContent(input);

  findProjectContentDrops: DataPrivacyApi["findProjectContentDrops"] = (input) =>
    this.#dropRules.findProjectContentDrops(input);

  getDroppedFieldFilter: DataPrivacyApi["getDroppedFieldFilter"] = async (input) =>
    this.#dropRules.getDroppedFieldFilter(input);

  judgeStoredFields: DataPrivacyApi["judgeStoredFields"] = async (input) =>
    this.#dropRules.judgeStoredFields(input);

  countPiiRedactionOutcomes: DataPrivacyApi["countPiiRedactionOutcomes"] = (input) =>
    this.#outcomes.findOutcomes(input);

  findPiiRedactionUsage: DataPrivacyApi["findPiiRedactionUsage"] = (input) =>
    this.#outcomes.findUsage(input);

  dropLogContent(input: { resourceLogs: readonly unknown[]; projectId: string }): Promise<void> {
    return this.#recordContentDrop.dropLogContent(input);
  }

  dropMetricContent(input: {
    resourceMetrics: readonly unknown[];
    projectId: string;
  }): Promise<void> {
    return this.#recordContentDrop.dropMetricContent(input);
  }

  redactLog(
    input: DataPrivacyLogRecord,
    piiRedactionLevel: DataPrivacyPiiRedactionLevel,
    tenantId?: string,
  ): Promise<void> {
    return this.#redaction.redactLog(
      input,
      piiRedactionLevel,
      tenantId ? createTenantId(tenantId) : undefined,
    );
  }

  redactMetricAttributes(
    input: DataPrivacyMetricAttributes,
    piiRedactionLevel: DataPrivacyPiiRedactionLevel,
    tenantId?: string,
  ): Promise<void> {
    return this.#redaction.redactMetricAttributes(
      input,
      piiRedactionLevel,
      tenantId ? createTenantId(tenantId) : undefined,
    );
  }

  async redactSpan(input: {
    span: OtlpSpan;
    resource: OtlpResource | null;
    piiRedactionLevel: DataPrivacyPiiRedactionLevel;
    tenantId: string;
  }): Promise<void> {
    await this.#redaction.redactSpan({
      span: input.span,
      resource: input.resource,
      piiRedactionLevel: input.piiRedactionLevel,
      tenantId: createTenantId(input.tenantId),
    });
  }

  async redactSpans(input: {
    spans: {
      span: OtlpSpan;
      resource: OtlpResource | null;
      piiRedactionLevel: DataPrivacyPiiRedactionLevel;
    }[];
    tenantId: string;
  }): Promise<void> {
    await this.#redaction.redactSpans({
      spans: input.spans,
      tenantId: createTenantId(input.tenantId),
    });
  }

  evaluatePiiOnModel(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    return this.#piiModel.evaluate(input);
  }

  evaluatePiiLocally(input: PiiLocalEvaluationInput): Promise<PiiLocalEvaluation> {
    return this.#piiLocalCheck.evaluate(input);
  }

  getPiiEvaluationAccess(input: { projectId: string }): Promise<PiiEvaluationAccess> {
    return this.#piiModel.evaluationAccessOf(input);
  }

  turnOnPiiRedaction(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel> {
    return this.#privacy.turnOnPiiRedaction(input);
  }

  dropSpanContent(input: { span: OtlpSpan; projectId: string }): Promise<SpanContentDropResult> {
    return this.#spanContentDrop.dropSpanContent(input);
  }
}
