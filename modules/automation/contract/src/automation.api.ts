import type { LangWatchQLStatementSaver } from "@langwatch/analytics-contract";
import { moduleApi } from "@langwatch/module";
import type { Monitor } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";

import type {
  AutomationRestCreateInput,
  AutomationRestUpdateInput,
} from "./automation-rest.schemas.ts";
import type {
  AutomationEvaluationAlertFire,
  AutomationEvaluationAlertFireQuery,
  AutomationTriggerSentRetention,
} from "./automation.ops.ts";
import type {
  AutomationListRow,
  PublicTrigger,
  CustomGraphNameRef,
  AutomationPersistCapStatus,
  SlackChannelListing,
} from "./automation.responses.ts";
import type {
  AutomationApiPreviewQueryMatchesInput,
  AutomationApiCreateInput,
  AutomationApiFireHistoryInput,
  AutomationApiListSlackChannelsInput,
  AutomationApiPreviewMatchedEmailInput,
  AutomationApiTestFireInput,
  AutomationEmailPreview,
  AutomationApiToggleTriggerInput,
  AutomationApiDeactivateProjectTriggersInput,
  AutomationApiUpdateTriggerFiltersInput,
  AutomationApiTriggerScope,
  AutomationApiUpsertInput,
  NextFiring,
  TriggerFirePage,
  TriggerLatestEvaluation,
} from "./automation.trpc-schemas.ts";
import type {
  EmailSuppression,
  EmailSuppressionPage,
  EmailSuppressionPageInput,
  EmailSuppressionRow,
  UnsubscribeView,
} from "./automation.ts";
import type {
  AutomationApiCopyFollowUpActionsInput,
  AutomationApiDescribeQueryInput,
  AutomationApiSaveFollowUpActionsInput,
  TriggerQueryDescription,
} from "./follow-up-actions.ts";
import type { AutomationPersistCapCount } from "./persist-cap.ts";
import type { TestFireInput, TestFireResult, TestFireTemplateDraft } from "./test-fire.ts";
import type { CreateTriggerCommand, UpdateTriggerCommand } from "./trigger.commands.ts";
import type {
  OperatorReportSchedule,
  ReportSchedule,
  TriggerFire,
  TriggerFireStats,
  TriggerMatchPreview,
  TriggerQueryCheck,
  TriggerQueryCheckRequest,
} from "./trigger.queries.ts";
import type { Trigger } from "./trigger.ts";
import type { WebhookDeliveryRow } from "./webhook-delivery.ts";

/**
 * The caller a write is attributed to, as the door resolved them. It travels as
 * an argument so one operation serves a browser session, an API key and a
 * background job without knowing which it is serving.
 */
export interface AutomationAuthor {
  readonly id: string;
}

/** The same caller, plus the address a test fire is delivered to (ADR-031). */
export interface AutomationTestFireAuthor extends AutomationAuthor {
  /** Null for a caller whose account carries no address. */
  readonly email: string | null;
}

/** Which unsubscribe affordance a confirmation arrived through. */
export type UnsubscribeChannel = "link" | "one-click";

/**
 * What the install-wide usage report counts here (ADR-156, section 10): how
 * many triggers were made, since `since` where one is given, and when the
 * first was. Times are epoch milliseconds.
 */
export interface AutomationUsageCount {
  readonly triggers: number;
  readonly firstTriggerAt?: number;
}

/** Callable automation capability shared by transports and process peers. */
export interface AutomationApi {
  getAllForProject(input: { projectId: string }): Promise<Trigger[]>;
  /** Every automation the list renders: redacted, with its monitors and graph. */
  listAutomations(input: { projectId: string }): Promise<AutomationListRow[]>;
  /** The ids, of the triggers given, whose online evaluation is paused or capped right now. */
  findPausedWithEvaluation(input: {
    projectId: string;
    triggers: readonly { id: string; monitorId?: string | null }[];
  }): Promise<string[]>;
  findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
  /** One automation with every secret stripped, for a browser to read. */
  findRedactedById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
  findLiveById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
  getById(input: { triggerId: string; projectId: string }): Promise<Trigger>;
  findByCustomGraphId(input: { projectId: string; customGraphId: string }): Promise<Trigger | null>;
  getByCustomGraphIds(input: { projectId: string; customGraphIds: string[] }): Promise<Trigger[]>;
  assertCustomGraphInProject(input: { customGraphId: string; projectId: string }): Promise<void>;
  customGraphExistsInProject(input: { customGraphId: string; projectId: string }): Promise<boolean>;
  getCustomGraphNamesByIds(input: {
    customGraphIds: string[];
    projectId: string;
  }): Promise<CustomGraphNameRef[]>;
  getMonitorsByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]>;
  /** How many undeleted automations follow up on this online evaluation, for its delete prompt. */
  countFollowUpActions(input: { projectId: string; monitorId: string }): Promise<number>;
  resolvePersistDailyCap(projectId: string): Promise<number>;
  readPersistCapCounts(input: {
    projectId: string;
    triggerIds: readonly string[];
    now: Instant;
    cap: number;
  }): Promise<Record<string, AutomationPersistCapCount>>;
  /** The ceiling and what each automation has spent of it today. */
  readDailyCapStatus(input: { projectId: string }): Promise<AutomationPersistCapStatus>;
  getFireStats(input: { projectId: string }): Promise<TriggerFireStats[]>;
  getRecentFires(input: {
    projectId: string;
    triggerId?: string;
    limit: number;
  }): Promise<TriggerFire[]>;
  getRecentWebhookDeliveries(input: {
    projectId: string;
    triggerId: string;
    limit: number;
  }): Promise<WebhookDeliveryRow[]>;
  getReportSchedules(input: { projectId: string }): Promise<ReportSchedule[]>;
  /** The Slack conversations a connection's bot can see, for the channel picker. */
  listSlackChannels(input: AutomationApiListSlackChannelsInput): Promise<SlackChannelListing>;
  create(input: CreateTriggerCommand): Promise<Trigger>;
  createTraceAutomation(input: CreateTriggerCommand): Promise<Trigger>;
  /** The authoring surface's legacy create, with its per-action refusals. */
  createAutomation(input: AutomationApiCreateInput, author: AutomationAuthor): Promise<Trigger>;
  /** The authoring drawer's save: one row, whichever of the three kinds it is. */
  saveAutomation(input: AutomationApiUpsertInput, author: AutomationAuthor): Promise<Trigger>;
  /** Parse only: the plan a save of this query would store, or why it would be refused. */
  describeTriggerQuery(
    input: AutomationApiDescribeQueryInput,
    author: AutomationAuthor,
  ): Promise<TriggerQueryDescription>;
  /** Runs the query as the member over the last 7 days: at most 5 trace ids, never their text. */
  previewTriggerQueryMatches(
    input: AutomationApiPreviewQueryMatchesInput,
    member: AutomationAuthor,
  ): Promise<TriggerMatchPreview>;
  /** A query checked and run as an API key: why a save refuses it, or what it recently matched. */
  checkTriggerQueryForKey(request: TriggerQueryCheckRequest): Promise<TriggerQueryCheck>;
  /** An online evaluation's live follow-up actions, redacted, oldest first. */
  findFollowUpActions(input: { projectId: string; monitorId: string }): Promise<Trigger[]>;
  /** Replaces an evaluation's follow-up actions; one refused action writes nothing. */
  saveFollowUpActions(
    input: AutomationApiSaveFollowUpActionsInput,
    author: AutomationAuthor,
  ): Promise<Trigger[]>;
  /** A replicated evaluation's copy of its source's follow-up actions. */
  copyFollowUpActions(
    input: AutomationApiCopyFollowUpActionsInput,
  ): Promise<{ copied: number; skipped: number }>;
  /** Pausing and resuming, a report's calendar entry included; a resume checks the query too. */
  setAutomationActive(
    input: AutomationApiToggleTriggerInput,
    author: AutomationAuthor,
  ): Promise<Trigger>;
  /**
   * Suspension (ADR-209): pauses every active trigger of the projects through
   * `setAutomationActive`'s path. Answers how many were active; a rerun, 0.
   */
  deactivateProjectTriggers(
    input: AutomationApiDeactivateProjectTriggersInput,
  ): Promise<{ deactivated: number }>;
  /** Replaces one automation's condition, keeping it from matching everything. */
  replaceAutomationFilters(
    input: AutomationApiUpdateTriggerFiltersInput,
    author: AutomationAuthor,
  ): Promise<Trigger>;
  update(input: UpdateTriggerCommand): Promise<Trigger>;
  /** Main's public-API read: one live automation, redacted; `trigger_not_found` on a miss. */
  getPublicTrigger(input: { projectId: string; triggerId: string }): Promise<PublicTrigger>;
  /** Main's public-API create: held to the dashboard's rules, credentials never read back. */
  createPublicTrigger(input: {
    projectId: string;
    actorId: string;
    /** The key the request came on: a query may read only what that key may. */
    saver: LangWatchQLStatementSaver;
    input: AutomationRestCreateInput;
  }): Promise<PublicTrigger>;
  /** Main's public-API update: channel and kind fixed, a sent-back placeholder keeps the secret. */
  updatePublicTrigger(input: {
    projectId: string;
    triggerId: string;
    actorId: string;
    /** The key the request came on: a query may read only what that key may. */
    saver: LangWatchQLStatementSaver;
    input: AutomationRestUpdateInput;
  }): Promise<PublicTrigger>;
  /** Main's public-API pause/resume: `trigger_not_found` on a miss; a resumed report re-syncs. */
  setPublicTriggerActive(input: {
    projectId: string;
    triggerId: string;
    active: boolean;
    /** Who a stored query is checked for before it is switched on. */
    saver: LangWatchQLStatementSaver;
  }): Promise<PublicTrigger>;
  /** Main's public-API delete: `trigger_not_found` on a miss; a report's schedule retires too. */
  deletePublicTrigger(input: { projectId: string; triggerId: string }): Promise<void>;
  /** One keyset page of an automation's fires, newest first; `trigger_not_found` on a miss. */
  getFireHistory(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage>;
  /** Main's tRPC view read: the same page, but empty rather than refused on a miss. */
  listFireHistoryPage(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage>;
  /** The alert's latest recorded check: zero rows when it has never been evaluated. */
  findLatestEvaluation(input: AutomationApiTriggerScope): Promise<TriggerLatestEvaluation[]>;
  /** When the automation acts next; `trigger_not_found` on a miss. */
  getNextFiring(input: AutomationApiTriggerScope): Promise<NextFiring>;
  /** Sends a stored automation's message to its own saved destination, capped per project. */
  testFireStoredTrigger(input: { projectId: string; triggerId: string }): Promise<TestFireResult>;
  delete(input: { triggerId: string; projectId: string }): Promise<void>;
  /** Deactivates and soft-deletes one automation in a single write. */
  softDeleteById(input: { triggerId: string; projectId: string }): Promise<Trigger>;
  syncReportSchedule(input: {
    projectId: string;
    triggerId: string;
    cron: string;
    timezone: string;
  }): Promise<void>;
  removeReportSchedule(input: { projectId: string; triggerId: string }): Promise<void>;
  /** Every live report's schedule across projects, for the operator scheduler. */
  findAllReportSchedules(): Promise<OperatorReportSchedule[]>;
  /** An operator's pause or resume of one report's schedule; the automation stays as saved. */
  setReportScheduleActive(input: {
    projectId: string;
    triggerId: string;
    active: boolean;
  }): Promise<void>;
  /** An operator's run-now: one extra send. Throws `ReportHeldForOwnerError` for a held report. */
  requestReportRun(input: { projectId: string; triggerId: string }): Promise<void>;
  /** An operator's release of a run held past staleness; only the run it names is released. */
  clearReportRun(input: { projectId: string; triggerId: string; requestId: string }): Promise<void>;
  invalidate(projectId: string): Promise<void>;
  assertTraceConditionPresent(filters: Record<string, unknown> | undefined): void;
  assertConditionSurvivesEdit(input: {
    existing: Trigger;
    filters: Record<string, unknown> | undefined;
  }): void;
  validateTemplateDraft(input: TestFireTemplateDraft): void;
  getProjectIdentity(projectId: string): Promise<{ name: string; slug: string }>;
  testFire(input: TestFireInput): Promise<TestFireResult>;
  /** The authoring drawer's test-fire button, throttled and self-addressed. */
  sendTestFire(
    input: AutomationApiTestFireInput,
    author: AutomationTestFireAuthor,
  ): Promise<TestFireResult>;
  /** Renders the email an authoring draft would send, without delivering it. */
  previewTriggerEmail(
    input: AutomationApiPreviewMatchedEmailInput,
  ): Promise<AutomationEmailPreview>;
  findUnsubscribeView(input: {
    token: string;
  }): Promise<{ projectName: string; triggerName: string | null; email: string } | null>;
  /** The unsubscribe page's own read, throttled per caller (ADR-031). */
  resolveUnsubscribeView(input: {
    token: string;
    callerAddress: string | null;
  }): Promise<UnsubscribeView>;
  confirmUnsubscribe(input: { token: string; scope: "trigger" | "project" }): Promise<void>;
  /** The same confirmation from either affordance, throttled per caller. */
  acceptUnsubscribe(input: {
    token: string;
    scope: "trigger" | "project";
    callerAddress: string | null;
    via: UnsubscribeChannel;
  }): Promise<void>;
  /** The operator-facing suppression list, audited because it reads addresses. */
  listSuppressions(input: { projectId: string; actorId: string }): Promise<EmailSuppressionRow[]>;
  /** One audited page of the same list, newest first; `nextCursor` is null on the last page. */
  listSuppressionsPage(
    input: EmailSuppressionPageInput & { actorId: string },
  ): Promise<EmailSuppressionPage>;
  removeSuppression(input: { id: string; projectId: string }): Promise<void>;
  /** Every suppression for a project, each carrying the trigger name it names. */
  getAllEnriched(input: {
    projectId: string;
  }): Promise<(EmailSuppression & { triggerName: string | null })[]>;
  /**
   * The platform's own address for one automation resource, built from
   * the project's slug and the path the caller resolved. The REST
   * declaration has no request-scoped builder, so the app composes it.
   */
  platformUrl(input: { projectSlug: string; path: string }): string;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AutomationUsageCount>;
  /** Staff investigation read (ADR-202): the TriggerSent prune's last runs and what it has left. */
  getTriggerSentRetention(): Promise<AutomationTriggerSentRetention>;
  /**
   * Staff investigation read (ADR-202): sent alerts of triggers that read evaluations, across
   * every project, fired in `[since, until)`, newest first, at most `limit`.
   */
  findEvaluationAlertFires(
    input: AutomationEvaluationAlertFireQuery,
  ): Promise<AutomationEvaluationAlertFire[]>;
}

export const AutomationApi = moduleApi<AutomationApi>()("automation");
