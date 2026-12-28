import { moduleApi } from "@langwatch/module";
import type { OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";

import type {
  DroppedFieldFilter,
  ProjectContentDrop,
  StoredFieldGroup,
  StoredFieldVerdict,
} from "./data-privacy.content-drop.ts";
import type { PiiCallInput, PiiDetection, PiiRedaction } from "./data-privacy.pii-calls.ts";
import type {
  PiiEvaluationAccess,
  PiiEvaluationOnModel,
  PiiEvaluationOnModelInput,
  PiiLocalEvaluation,
  PiiLocalEvaluationInput,
} from "./data-privacy.pii-evaluation.ts";
import type {
  PiiCheckTerms,
  PiiCheckTermsWrite,
  PiiModelKeptFree,
  PiiModelKeptFreeWrite,
} from "./data-privacy.pii-financing.ts";
import type { PiiReadAroundEstimate } from "./data-privacy.pii-read-around.ts";
import type { DataPrivacySnapshot } from "./data-privacy.snapshot.ts";
import type {
  ContentCategory,
  DataPrivacyConfig,
  DataPrivacyPiiRedactionLevel,
  DataPrivacyPolicy,
  DataPrivacyScope,
  PiiModelScope,
  PiiModelScopeWrite,
  PiiRedactionOutcomeCount,
  PiiRedactionOutcomeQuery,
  PiiRedactionUsageCount,
  PrivacyPolicyRequestMemo,
  ResolvedDataPrivacy,
} from "./data-privacy.ts";

/**
 * The signed-in person a scoped privacy write is decided for. Only the id
 * travels: the tRPC runtime hands a handler an actor and nothing else, and
 * anything further about the person is resolved server-side.
 */
export type DataPrivacyCallerInput = { userId: string };

/** The (scope, personalOnly) target one rule hangs on. */
export type DataPrivacyScopeTarget = {
  projectId: string;
  scope: DataPrivacyScope;
  personalOnly: boolean;
};

/** A rule target anchored to its organization: the page with no project, or an organization key. */
export type DataPrivacyOrganizationScopeTarget = {
  organizationId: string;
  scope: DataPrivacyScope;
  personalOnly: boolean;
};

/** Who an organization-anchored write is for: a signed-in person, or null for an API key. */
export type DataPrivacyOptionalCallerInput = { userId: string | null };

/**
 * Whether the caller accepts paying for a PII model LangWatch financed until now; a PII change on
 * such an organization is refused without it (pii-model-financing.feature).
 */
export type DataPrivacyPaidPiiInput = { acceptPaidPii?: boolean | undefined };

export type DataPrivacyLogRecord = {
  body: string;
  attributes: Record<string, string>;
  resourceAttributes: Record<string, string>;
  attributeNames?: Record<string, string>;
  /**
   * The record this is, which the PII redaction model's priced request id is derived from: a
   * repeat of the same text in another record is another call (ADR-201).
   */
  recordKey?: string;
};

export type DataPrivacyMetricAttributes = {
  attributes: Record<string, string>;
  resourceAttributes: Record<string, string>;
  attributeNames?: Record<string, string>;
  /**
   * The record this is, which the PII redaction model's priced request id is derived from: a
   * repeat of the same text in another record is another call (ADR-201).
   */
  recordKey?: string;
};

/** What one span's content drop removed: the only record of it, as the span is stored stripped. */
export interface SpanContentDropResult {
  droppedCount: number;
  droppedCategories: string[];
  /** Attribute keys removed by custom attribute rules (names only, deduped). */
  droppedAttributeKeys: string[];
}

/** Callable data-privacy operations shared by process peers after composition. */
export interface DataPrivacyApi {
  getResolvedForProject(input: { projectId: string }): Promise<ResolvedDataPrivacy>;
  /**
   * The strictest fold of every listed project's policy, for a read that sees
   * several (ADR-177 decision 9). The memo holds one request's folds.
   */
  getResolvedForProjects(input: {
    projectIds: readonly string[];
    memo?: PrivacyPolicyRequestMemo;
  }): Promise<ResolvedDataPrivacy>;
  /**
   * Hands the deployment's Google service-account credential, which this
   * module owns, to `build` — undefined where none is configured — and
   * answers what `build` made of it: the value never leaves the closure.
   */
  intoGoogleApplicationCredentials<Out>(build: (credential: string | undefined) => Out): Out;
  listOrganizationRules(input: { organizationId: string }): Promise<DataPrivacyPolicy[]>;
  /**
   * The system write, anchored to an organization the caller already resolved.
   * The settings door does not use it: it goes through `setScopeRule`, which
   * authorizes the target scope first.
   */
  setForScope(input: {
    organizationId: string;
    scope: DataPrivacyScope;
    personalOnly: boolean;
    config: DataPrivacyConfig;
  }): Promise<DataPrivacyPolicy>;
  removeForScope(input: {
    organizationId: string;
    scope: DataPrivacyScope;
    personalOnly: boolean;
  }): Promise<void>;

  /** The level this project's PII is redacted at; a custom entity list reads as STRICT. */
  getPiiRedactionLevel(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel>;
  /**
   * Writes the level into the project's own rule, keeping every other field it sets.
   * @throws {PiiFinancingAcceptanceRequiredError} for a change on an organization LangWatch pays
   * the PII model for, which only its settings page can make
   */
  setPiiRedactionLevel(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void>;

  /**
   * Throws as `setPiiRedactionLevel` would for a change LangWatch pays for, writing nothing, so a
   * caller that saves more beside the level refuses the whole request first.
   */
  assertPiiRedactionLevelSettable(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void>;

  /**
   * The project's resolved model scope, for a staff session of its organization (ADR-202).
   * @throws {ProjectNotFoundError} for a project of another organization, as for none
   */
  getPiiModelScope(input: { organizationId: string; projectId: string }): Promise<PiiModelScope>;
  /**
   * Sets the model fields, skipped categories and patterns on one existing Strict or Custom rule
   * above the project, keeping every other field, and answers the project's scope after (ADR-202).
   * @throws {PiiModelScopeNeedsStrictError} when that rule sets no Strict or Custom level
   */
  setPiiModelScope(input: PiiModelScopeWrite): Promise<PiiModelScope>;
  /**
   * What reading around the project's patterns would have read and cost on each of the last `days`
   * UTC days, counted while its rule is in count mode; for a staff session (ADR-202, ADR-278).
   * @throws {ProjectNotFoundError} for a project of another organization, as for none
   */
  findPiiReadAroundEstimates(input: {
    organizationId: string;
    projectId: string;
    days: number;
  }): Promise<PiiReadAroundEstimate[]>;
  /**
   * Staff only (ADR-202): keeps LangWatch paying the PII model for the organization whatever its
   * admins change, up to the monthly cap, or stops that.
   */
  setPiiModelKeptFree(input: PiiModelKeptFreeWrite): Promise<PiiModelKeptFree>;
  /**
   * Staff only (ADR-202): keeps the organization's PII checks free up to an amount a month,
   * charges them from now with no admin's yes, sets their maximum, or takes any of it away.
   * @throws {PiiChecksPriceAlreadyAcceptedError} for free checks once an admin accepted a price
   * @throws {PiiModelPlanRequiredError} for a charge on the free plan
   * @throws {PiiFinancingNotChargeableError} for a charge no bill or credits can carry
   * @throws {PiiModelUnansweredError} when whether it can be charged could not be read
   */
  setPiiCheckTerms(input: PiiCheckTermsWrite): Promise<PiiCheckTerms>;

  /**
   * The privacy settings surface. Each operation authorizes the caller against
   * the scope it acts on after anchoring that scope to the acting project's
   * organization, never against the project id the input also carries.
   */
  getSnapshot(input: { projectId: string } & DataPrivacyCallerInput): Promise<DataPrivacySnapshot>;
  setScopeRule(
    input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy>;
  removeScopeRule(
    input: DataPrivacyScopeTarget & DataPrivacyCallerInput & DataPrivacyPaidPiiInput,
  ): Promise<void>;
  /** The settings snapshot for the organization itself, with no project in scope. */
  getOrganizationSnapshot(
    input: { organizationId: string } & DataPrivacyCallerInput,
  ): Promise<DataPrivacySnapshot>;
  /**
   * Writes the rule at a target of this organization; the door asked the target tier's
   * permission. Only a person who manages the organization adds an API key (ADR-208).
   * @throws {ScopeTargetNotFoundError} for a target that does not exist
   * @throws {ScopeOutsideOrganizationError} for a target of another organization
   */
  setOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget & {
      config: DataPrivacyConfig;
    } & DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy>;
  /** Removes the rule at a target of this organization, refused as the write is. */
  removeOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget &
      DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<void>;
  /**
   * Records an organization admin's acceptance of the PII Redaction Model's price, which a
   * priced Cloud organization needs before Strict runs on the model (ADR-201 decision 15). The
   * door authorizes the organization; a second acceptance keeps the first.
   */
  acceptPiiRedactionModel(
    input: { organizationId: string } & DataPrivacyCallerInput,
  ): Promise<void>;

  /**
   * An admin's acceptance of the price for PII checks alone; traces are left as they were. A
   * second acceptance keeps the first. An API key has no `userId` and is always refused.
   * @throws {PiiChecksPriceAdminOnlyError}, {PiiModelPlanRequiredError} on the free plan,
   * {PiiFinancingNotChargeableError} or {PiiModelUnansweredError}: nothing is saved
   */
  acceptPiiChecksPrice(input: { projectId: string; userId: string | null }): Promise<void>;
  /** The terms of the project's organization's PII checks. Throws when they cannot be read. */
  getPiiCheckTerms(input: { projectId: string }): Promise<PiiCheckTerms>;
  /**
   * Whether the project's PII checks may stay switched on: an admin accepted a price that covers
   * them, or staff charge them or keep them free. False self-hosted. Throws when the terms cannot
   * be read.
   */
  isPiiCheckLeftOn(input: { projectId: string }): Promise<boolean>;

  /**
   * A PII call on PII Redaction 1: `pii_price_not_accepted` until an admin accepts the price;
   * `pii_credits_required` (402) when nobody pays and no free allowance is left (ADR-250, ADR 002),
   * `pii_free_allowance_used` past it with credits off; else priced per character per `requestKey`.
   */
  detectPii(input: PiiCallInput): Promise<PiiDetection>;
  /** As `detectPii`, answering the text with each entity replaced by its type marker. */
  redactPii(input: PiiCallInput): Promise<PiiRedaction>;

  /**
   * True when this project's resolved policy drops any span content at
   * all — the interlock the ingest edge checks before externalizing inline
   * media, so bytes are never stored for content the policy will discard.
   */
  dropsAnyContent(input: { projectId: string }): Promise<boolean>;
  /** Which of the named organizations hold a rule that drops content, at any scope (ADR-202). */
  findOrganizationsDroppingContent(input: {
    organizationIds: readonly string[];
  }): Promise<string[]>;
  /**
   * What each named project of one organization drops, with the rules behind it (ADR-202): a
   * project that drops nothing is absent. Counts custom patterns and never answers one.
   */
  findProjectContentDrops(input: {
    organizationId: string;
    projectIds: readonly string[];
  }): Promise<ProjectContentDrop[]>;
  /** The field names under which stored logs and metrics can hold the named categories. */
  getDroppedFieldFilter(input: {
    categories: readonly ContentCategory[];
  }): Promise<DroppedFieldFilter>;
  /** Whether each group holds a field the drop at ingest removes, in the order asked. */
  judgeStoredFields(input: {
    categories: readonly ContentCategory[];
    groups: readonly StoredFieldGroup[];
  }): Promise<StoredFieldVerdict[]>;
  /** Every organization's tallied PII redaction model outcomes per UTC day over the range. */
  countPiiRedactionOutcomes(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionOutcomeCount[]>;
  /**
   * Every organization's tallied PII redaction model usage per UTC day, use and outcome over the
   * range, with characters, calls and held repeats. Tallied from release 2026-12-09 on.
   */
  findPiiRedactionUsage(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionUsageCount[]>;

  /**
   * Strips the content the project's policy never stores from decoded OTLP `resourceLogs`, in
   * place, before redaction. Throws when the policy cannot be read: store nothing then.
   */
  dropLogContent(input: { resourceLogs: readonly unknown[]; projectId: string }): Promise<void>;
  /** As `dropLogContent`, for the attributes of decoded OTLP `resourceMetrics`. */
  dropMetricContent(input: {
    resourceMetrics: readonly unknown[];
    projectId: string;
  }): Promise<void>;
  redactLog(
    input: DataPrivacyLogRecord,
    piiRedactionLevel: DataPrivacyPiiRedactionLevel,
    tenantId?: string,
  ): Promise<void>;
  redactMetricAttributes(
    input: DataPrivacyMetricAttributes,
    piiRedactionLevel: DataPrivacyPiiRedactionLevel,
    tenantId?: string,
  ): Promise<void>;

  /** Redacts the span and its resource in place, at the level the ingest resolved. */
  redactSpan(input: {
    span: OtlpSpan;
    resource: OtlpResource | null;
    piiRedactionLevel: DataPrivacyPiiRedactionLevel;
    tenantId: string;
  }): Promise<void>;
  /**
   * Redacts several spans of one tenant in place, each at its own level. Spans that go to the PII
   * model share calls of up to 8,000 characters, so a trace's spans cost one call, not one each.
   */
  redactSpans(input: {
    spans: {
      span: OtlpSpan;
      resource: OtlpResource | null;
      piiRedactionLevel: DataPrivacyPiiRedactionLevel;
    }[];
    tenantId: string;
  }): Promise<void>;
  /**
   * Checks one evaluator or guardrail text on the PII model (ADR-213), billed on a paid plan.
   * `failed` when the model gave no answer; throws `PiiModelPlanRequiredError` without a plan.
   */
  evaluatePiiOnModel(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel>;
  /**
   * Checks one evaluator or guardrail text inside this process, for a project nobody pays the PII
   * model for: never billed and not counted as model usage. Throws `PiiTextTooLongError` past the
   * model's own limit.
   */
  evaluatePiiLocally(input: PiiLocalEvaluationInput): Promise<PiiLocalEvaluation>;
  /** Whether the project's organization can run the PII evaluator, for the picker (ADR-213). */
  getPiiEvaluationAccess(input: { projectId: string }): Promise<PiiEvaluationAccess>;
  /**
   * Turns PII redaction on at Essential in the project's own rule where it resolves to off, and
   * answers the level after; a level already on is left as it is (modules/data-privacy/adrs/002).
   */
  turnOnPiiRedaction(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel>;
  /** Strips the content the project's policy never stores; fail-open, never throws. */
  dropSpanContent(input: { span: OtlpSpan; projectId: string }): Promise<SpanContentDropResult>;
}

export const DataPrivacyApi = moduleApi<DataPrivacyApi>()("data-privacy");
