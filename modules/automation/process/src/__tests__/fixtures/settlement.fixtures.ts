import type { TriggerSummary } from "@langwatch/automation-contract";
import type { IntentContext } from "@langwatch/eventing";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { frozenAt } from "@langwatch/test-harness";
import type {
  DerivedTraceEvent,
  TraceOutgoingContent,
  TraceOutgoingMarker,
  TraceRecord,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { SlackDestinationService } from "../../features/slack/services/slack-destination.service.ts";
import { AutomationWebhookSecretsService } from "../../services/automation-webhook-secrets.service.ts";
import {
  AutomationEmailCapRepository,
  type EmailCapClaim,
  type EmailCapSend,
} from "../../repositories/automation-email-cap.repository.ts";
import { MemoryAutomationEmailCapRepository } from "../../repositories/memory/memory.automation-email-cap.repository.ts";
import { MemoryAutomationPersistCapRepository } from "../../repositories/memory/memory.automation-persist-cap.repository.ts";
import { AutomationNotificationDelivery } from "../../channels/automation-notification-delivery.channel.ts";
import { AutomationDatasetMapper, AutomationPersistActionService } from "../../features/runaway/services/persist-action.service.ts";
import { AutomationPersistActionRepository } from "../../repositories/automation-persist-action.repository.ts";
import {
  AutomationSettlementEvaluationRepository,
  AutomationSettlementTraceRepository,
} from "../../repositories/automation-settlement-read.repository.ts";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type { AutomationSettlementMatchConfirmation } from "../../features/settlement/services/automation-settlement-match-confirmation.service.ts";
import { AutomationSettlementObservability } from "../../features/settlement/services/automation-settlement-observability.service.ts";
import type { AutomationSettlementLedgerRepository } from "../../repositories/automation-settlement-ledger.repository.ts";
import { AutomationEmailCapService } from "../../features/runaway/services/email-cap.service.ts";
import { AutomationSettlementDispatchService } from "../../features/settlement/services/trigger-settlement-dispatch.service.ts";
import { type Instant, Temporal, toDate } from "@langwatch/time";
import { contentRestriction } from "./content-restriction.fixture.ts";
import { sealWith } from "./trigger-secrets.fixture.ts";
import type { Monitor } from "@langwatch/monitor-contract";
import type { AutomationHolds } from "../../services/automation-owner-hold.service.ts";
import { monitorGateOver, NOTHING_HELD } from "../testing.ts";

function unavailable(): never {
  throw new Error("unused test capability");
}

export function settlementTrigger(
  action: TriggerSummary["action"],
  overrides: Partial<TriggerSummary> = {},
): TriggerSummary {
  return {
    id: "trigger-1",
    projectId: "project-1",
    name: "Settlement test",
    action,
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters: {},
    filterQuery: null,
    alertType: "WARNING",
    message: "",
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    ...overrides,
  };
}

export function settlementContext(
  messageKey = "process:trigger-1:digest:1000:batch",
): IntentContext {
  return {
    processName: "triggerSettlement",
    projectId: "project-1",
    processKey: "trigger-1",
    tenantId: "project-1",
    messageKey,
    attempt: 1,
  };
}

export function settlementTrace(traceId: string): TraceRecord {
  return {
    trace_id: traceId,
    project_id: "project-1",
    metadata: { environment: "test" },
    timestamps: { started_at: 100, inserted_at: 100, updated_at: 100 },
    spans: [
      {
        span_id: "span-1",
        trace_id: traceId,
        type: "llm",
        timestamps: { started_at: 100, finished_at: 100 },
      },
    ],
  };
}

export function settlementSummary(
  traceId: string,
  overrides: Partial<TraceSummaryData> = {},
): TraceSummaryData {
  return {
    traceId,
    traceName: "trace",
    spanCount: 1,
    totalDurationMs: 1,
    computedIOSchemaVersion: "1",
    computedInput: `input:${traceId}`,
    computedOutput: `output:${traceId}`,
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    outputFromRootSpan: false,
    outputSpanEndTimeMs: 0,
    blockedByGuardrail: false,
    rootSpanType: null,
    containsAi: false,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes: { "langwatch.origin": "application" },
    occurredAt: 100,
    createdAt: 100,
    updatedAt: 100,
    LastEventOccurredAt: 100,
    ...overrides,
  };
}

/**
 * Exactly `AutomationSettlementLedgerRepository`'s ten methods -- the settlement
 * dispatch path's whole dependency on Automation (ADR-133). No method
 * beyond the port belongs here; nothing in this suite reaches one.
 */
class SettlementAutomationService implements AutomationSettlementLedgerRepository {
  readonly claims: { triggerId: string; traceId: string; projectId: string }[] = [];
  readonly lastRuns: { triggerId: string; projectId: string }[] = [];
  readonly capInputs: Record<string, unknown>[] = [];
  readonly breachInputs: Record<string, unknown>[] = [];
  readonly webhookDeliveries: Record<string, unknown>[] = [];
  readonly claimed = new Set<string>();
  claimFailures = 0;
  activeTriggerReads = 0;
  persistCapReads = 0;
  breachError: unknown = null;
  activeTrigger: TriggerSummary | null;
  persistCap = 100;
  persistDecision = { allowed: true, count: 1, cap: 100, skipped: 0 };

  constructor(trigger: TriggerSummary) {
    this.activeTrigger = trigger;
  }

  async findActiveTraceTriggersForProject(): Promise<TriggerSummary[]> {
    this.activeTriggerReads += 1;
    return this.activeTrigger ? [this.activeTrigger] : [];
  }

  async claimSend(input: {
    triggerId: string;
    traceId: string;
    projectId: string;
  }): Promise<boolean> {
    this.claims.push(input);
    if (this.claimFailures > 0) {
      this.claimFailures -= 1;
      throw new Error("claim write failed");
    }
    this.claimed.add(input.traceId);
    return true;
  }

  async isSendClaimed(input: { traceId: string }): Promise<boolean> {
    return this.claimed.has(input.traceId);
  }

  async filterSendClaimed(input: { traceIds: string[] }): Promise<Set<string>> {
    return new Set(input.traceIds.filter((traceId) => this.claimed.has(traceId)));
  }

  /** Earlier fires of a reused trace id, by trace id, as the tests set them. */
  readonly lapsedFires = new Map<string, number>();

  async findLapsedSends(input: { traceIds: string[] }): Promise<Map<string, number>> {
    return new Map(
      input.traceIds.flatMap((traceId) => {
        const at = this.lapsedFires.get(traceId);
        return at === undefined ? [] : [[traceId, at] as const];
      }),
    );
  }

  async updateLastRunAt(input: { triggerId: string; projectId: string }): Promise<void> {
    this.lastRuns.push(input);
  }

  async filterSuppressed(input: { emails: string[] }): Promise<string[]> {
    return input.emails;
  }

  async resolvePersistDailyCap(): Promise<number> {
    this.persistCapReads += 1;
    return this.persistCap;
  }

  async consumePersistCapSlot(input: {
    projectId: string;
    triggerId: string;
    now: Instant;
    cap: number;
    dedupKey: string;
  }) {
    this.capInputs.push(input);
    return this.persistDecision;
  }

  async handlePersistCapBreach(input: Record<string, unknown>): Promise<void> {
    this.breachInputs.push(input);
    if (this.breachError) throw this.breachError;
  }

  async recordWebhookDelivery(input: Record<string, unknown>): Promise<void> {
    this.webhookDeliveries.push(input);
  }
}

export interface SettlementProjectReads {
  reads: number;
}

export type SettlementProjects = ProjectApi & SettlementProjectReads;

export const SETTLEMENT_PROJECT: Project = {
  id: "project-1",
  name: "Test project",
  slug: "test-project",
  apiKey: "api-key",
  lwqlKey: "lwql-key",
  teamId: "team-1",
  language: "typescript",
  framework: "other",
  kind: "application",
  firstMessage: false,
  integrated: true,
  createdAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
  updatedAt: toDate(Temporal.Instant.fromEpochMilliseconds(0)),
  userLinkTemplate: null,
  traceSharingEnabled: false,
  presenceEnabled: false,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  archivedAt: null,
  isPersonal: false,
  ownerUserId: null,
  personalFeatures: {},
  departmentId: null,
  langyEgressAllowlist: null,
  lastCodingAgentSessionAt: null,
  lastCodingAgentPullRequestAt: null,
};

/** The ProjectApi reads settlement makes, counting project reads. */
export function createSettlementProjects(): SettlementProjects {
  const projects: SettlementProjects = Object.assign<ProjectApi, SettlementProjectReads>(
    createApiFixture<ProjectApi>(
      {
        getOrganizationId: () => Promise.resolve("organization-1"),
        findPersonalWorkspaceOwner: async () => null,
        findOrganizationId: () => Promise.resolve("organization-1"),
        findById: (id) => {
          projects.reads += 1;
          return Promise.resolve(id === SETTLEMENT_PROJECT.id ? SETTLEMENT_PROJECT : null);
        },
      },
      "ProjectApi",
    ),
    { reads: 0 },
  );
  return projects;
}

/**
 * The traces a settlement re-reads, as this feature's own port declares
 * them -- not Trace's service, since inheriting that whole surface grows
 * a new `never` member every time Trace adds one settlement never calls.
 */
class SettlementTraceService extends AutomationSettlementTraceRepository {
  readonly summaries = new Map<string, TraceSummaryData>();
  readonly records = new Map<string, TraceRecord>();
  readonly recordErrors = new Map<string, unknown>();
  /** Whether the project restricts any part of its trace content. */
  restricted = false;

  hideRestrictedContent<Content extends TraceOutgoingContent>(input: {
    projectId: string;
    contents: readonly Content[];
    marker: TraceOutgoingMarker;
  }): Promise<Content[]> {
    return contentRestriction({ restricted: this.restricted })(input);
  }

  classifyQuery(): never {
    return unavailable();
  }

  async getById(input: { traceId: string }): Promise<TraceRecord> {
    const error = this.recordErrors.get(input.traceId);
    if (error) throw error;
    return this.records.get(input.traceId) ?? settlementTrace(input.traceId);
  }

  async deriveEvents(): Promise<DerivedTraceEvent[]> {
    return [];
  }

  async findSummary(input: { traceId: string }): Promise<TraceSummaryData | null> {
    return this.summaries.get(input.traceId) ?? null;
  }
}

class SettlementConfirmation implements AutomationSettlementMatchConfirmation {
  readonly rejected = new Set<string>();

  async confirms(input: { traceId: string }): Promise<boolean> {
    return !this.rejected.has(input.traceId);
  }
}

class SettlementDelivery extends AutomationNotificationDelivery {
  readonly legacyEmails: Record<string, unknown>[] = [];
  readonly emails: Record<string, unknown>[] = [];
  readonly slackWebhooks: Record<string, unknown>[] = [];
  readonly legacySlackWebhooks: Record<string, unknown>[] = [];
  readonly slackBots: Record<string, unknown>[] = [];
  readonly webhooks: { eventId: string; body?: unknown }[] = [];

  async sendLegacyEmail(input: Record<string, unknown>): Promise<void> {
    this.legacyEmails.push(input);
  }
  async sendEmail(input: Record<string, unknown>): Promise<void> {
    this.emails.push(input);
  }
  async sendSlackWebhook(input: Record<string, unknown>): Promise<void> {
    this.slackWebhooks.push(input);
  }
  async sendLegacySlackWebhook(input: Record<string, unknown>): Promise<void> {
    this.legacySlackWebhooks.push(input);
  }
  async sendSlackBot(input: Record<string, unknown>): Promise<void> {
    this.slackBots.push(input);
  }
  async sendWebhook(input: {
    eventId: string;
    body?: unknown;
  }): Promise<{ dispatchId: string; status: number }> {
    this.webhooks.push(input);
    return { dispatchId: input.eventId, status: 200 };
  }
}

class SettlementEmailCapStore extends AutomationEmailCapRepository {
  readonly claimKeys: string[] = [];
  private readonly counts = MemoryAutomationEmailCapRepository.create();

  claimSend(send: EmailCapSend): Promise<EmailCapClaim> {
    this.claimKeys.push(send.claim);
    return this.counts.claimSend(send);
  }

  countSends(input: Readonly<{ window: string; now: Instant }>): Promise<number> {
    return this.counts.countSends(input);
  }
}

class SettlementMapper extends AutomationDatasetMapper {
  map(input: { trace: TraceRecord }): Record<string, string | number>[] {
    return [{ traceId: input.trace.trace_id }];
  }
}

/** The selected rows a rows statement answers per trace; each read is kept. */
class SettlementQueryRows {
  readonly rows = new Map<string, Record<string, string | number>[]>();
  readonly reads: { traceId: string; occurredAtMs: number }[] = [];
  /** Whether each read left the evaluation's variables empty where content is restricted. */
  readonly hidesVariables: boolean[] = [];
  failure: unknown;

  async findSelectedRows(input: {
    traceId: string;
    occurredAtMs: number;
    hidesRestrictedVariables?: boolean;
  }): Promise<Record<string, string | number>[]> {
    this.hidesVariables.push(input.hidesRestrictedVariables ?? false);
    this.reads.push({ traceId: input.traceId, occurredAtMs: input.occurredAtMs });
    if (this.failure) throw this.failure;
    return this.rows.get(input.traceId) ?? [{ TraceId: input.traceId }];
  }
}

/** The stored results of each trace, as the label path reads them before it writes. */
class SettlementEvaluations extends AutomationSettlementEvaluationRepository {
  readonly runs = new Map<string, EvaluationRunData[]>();

  async findRunsByTraceId(input: { traceId: string }): Promise<EvaluationRunData[]> {
    return this.runs.get(input.traceId) ?? [];
  }
}

class SettlementWriter extends AutomationPersistActionRepository {
  readonly labelWrites: Record<string, unknown>[] = [];
  readonly annotationWrites: Record<string, unknown>[] = [];
  readonly datasetWrites: {
    datasetRecords: { id: string }[];
    matchesLooseNames?: boolean;
    redelivered?: boolean;
  }[] = [];
  readonly errors = new Map<string, unknown>();

  async addToAnnotationQueue(input: Record<string, unknown>): Promise<void> {
    this.annotationWrites.push(input);
  }

  async setTraceLabels(input: Record<string, unknown>): Promise<void> {
    this.labelWrites.push(input);
  }

  async addToDataset(input: {
    datasetRecords: { id: string }[];
    matchesLooseNames?: boolean;
    redelivered?: boolean;
  }): Promise<void> {
    const recordId = input.datasetRecords[0]?.id ?? "";
    const errorEntry = [...this.errors].find(([traceId]) => recordId.includes(traceId));
    const error = errorEntry?.[1];
    if (error) throw error;
    this.datasetWrites.push(input);
  }
}

class SettlementObservability extends AutomationSettlementObservability {
  readonly overflows: number[] = [];
  readonly captures: { error: Error; extra: Record<string, unknown> }[] = [];

  recordOverflow(flushed: number): void {
    this.overflows.push(flushed);
  }
  capture(error: Error, extra: Record<string, unknown>): void {
    this.captures.push({ error, extra });
  }
}

export function createSettlementFixture(
  trigger: TriggerSummary,
  holds: Pick<AutomationHolds, "isHeld"> = NOTHING_HELD,
  mapper: AutomationDatasetMapper = new SettlementMapper(),
): {
  service: AutomationSettlementDispatchService;
  automation: SettlementAutomationService;
  projects: SettlementProjects;
  traces: SettlementTraceService;
  confirmation: SettlementConfirmation;
  delivery: SettlementDelivery;
  writer: SettlementWriter;
  queryRows: SettlementQueryRows;
  evaluations: SettlementEvaluations;
  observability: SettlementObservability;
  emailCapStore: SettlementEmailCapStore;
  notifyCaps: MemoryAutomationPersistCapRepository;
  monitors: Monitor[];
  clock: ReturnType<typeof frozenAt>;
} {
  const automation = new SettlementAutomationService(trigger);
  const projects = createSettlementProjects();
  const traces = new SettlementTraceService();
  const confirmation = new SettlementConfirmation();
  const delivery = new SettlementDelivery();
  const writer = new SettlementWriter();
  const queryRows = new SettlementQueryRows();
  const evaluations = new SettlementEvaluations();
  const observability = new SettlementObservability();
  const clock = frozenAt("2026-01-01T00:00:00.000Z");
  const emailCapStore = new SettlementEmailCapStore();
  const notifyCaps = MemoryAutomationPersistCapRepository.create({ admission: true });
  const monitors: Monitor[] = [];
  traces.summaries.set("trace-1", settlementSummary("trace-1"));
  traces.summaries.set("trace-2", settlementSummary("trace-2"));
  traces.records.set("trace-1", settlementTrace("trace-1"));
  traces.records.set("trace-2", settlementTrace("trace-2"));
  const crypto = { encrypt: (value: string) => value, decrypt: (value: string) => value };
  const persistActions = AutomationPersistActionService.create({
    automation,
    projects,
    traces,
    mapper,
    writer,
    queryRows,
    evaluations,
  });
  const service = AutomationSettlementDispatchService.create({
    automation,
    projects,
    traces,
    confirmation,
    persistActions,
    notifyCaps,
    holds,
    monitorGate: monitorGateOver(monitors, () => clock.now()),
    delivery,
    emailCaps: AutomationEmailCapService.create({
      store: emailCapStore,
      fallback: MemoryAutomationEmailCapRepository.create(),
    }),
    slackDestinations: SlackDestinationService.create({
      slack: { findUsableSlackSecret: async () => [] },
      triggers: sealWith(crypto),
    }),
    webhooks: AutomationWebhookSecretsService.create(sealWith(crypto)),
    clock,
    observability,
    baseHost: "https://app.example.com",
    emailHourlyCap: 100,
    tenantDailyCap: 1_000,
  });

  return {
    service,
    automation,
    projects,
    traces,
    confirmation,
    delivery,
    writer,
    queryRows,
    evaluations,
    observability,
    emailCapStore,
    notifyCaps,
    monitors,
    clock,
  };
}
