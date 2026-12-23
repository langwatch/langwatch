import { createHash } from "node:crypto";

import {
  buildTemplateContext,
  DEFAULT_WEBHOOK_CONTENT_TYPE,
  InvalidActionParamsError,
  renderWebhookBody,
  type TemplateMatchInput,
  type TemplateContext,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { DispatchError } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { TraceNotFoundError, type TraceRecord } from "@langwatch/trace-contract";

import type { AutomationNotificationDelivery } from "../../../channels/automation-notification-delivery.channel.ts";
import type { AutomationPersistCapRepository } from "../../../repositories/automation-persist-cap.repository.ts";
import type { AutomationSettlementLedgerRepository } from "../../../repositories/automation-settlement-ledger.repository.ts";
import {
  AutomationTraceRecordUnavailableError,
  type AutomationSettlementTraceRepository,
} from "../../../repositories/automation-settlement-read.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import { storedActionParamsMessage } from "../../../rules/settlement-refusal.rules.ts";
import { buildUnlistedTracesUrl } from "../../../rules/trigger-notify-ceiling.rules.ts";
import type { AutomationHolds } from "../../../services/automation-owner-hold.service.ts";
import type { AutomationWebhookProvider } from "../../../services/automation-webhook-secrets.service.ts";
import type { AutomationProjectDirectory } from "../../../services/automation.service.ts";
import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";
import type { AutomationEmailCapService } from "../../runaway/services/email-cap.service.ts";
import type { SlackDestinationService } from "../../slack/services/slack-destination.service.ts";
import type { AutomationSettlementMatchConfirmation } from "./automation-settlement-match-confirmation.service.ts";
import type { AutomationSettlementObservability } from "./automation-settlement-observability.service.ts";
import { TriggerNotifyCeilingService } from "./trigger-notify-ceiling.service.ts";
import {
  TriggerSettlementEmailService,
  type SettlementNotificationCandidate,
} from "./trigger-settlement-email.service.ts";
import { TriggerSettlementSlackService } from "./trigger-settlement-slack.service.ts";
import { TriggerSettlementSubjectGateService } from "./trigger-settlement-subject-gate.service.ts";

const logger = createLogger("langwatch:automation:settlement-notification");

type NotificationComposition = {
  automation: AutomationSettlementLedgerRepository;
  /** Today's listed matches per trigger, against the daily ceiling (actions.md 2.4). */
  notifyCaps: Pick<AutomationPersistCapRepository, "consumeSlot" | "findCounts">;
  /** Where the evaluation a trigger follows up on stands, rechecked at send time. */
  monitorGate: Pick<TriggerMonitorGateService, "classify">;
  /** Whether the automation waits for its personal project's owner (ADR-272). */
  holds: Pick<AutomationHolds, "isHeld">;
  projects: AutomationProjectDirectory;
  traces: AutomationSettlementTraceRepository;
  confirmation: AutomationSettlementMatchConfirmation;
  delivery: AutomationNotificationDelivery;
  emailCaps: AutomationEmailCapService;
  slackDestinations: Pick<
    SlackDestinationService,
    "findSlackDestination" | "getMissingDispatchError"
  >;
  webhooks: AutomationWebhookProvider;
  clock: AutomationClock;
  observability: AutomationSettlementObservability;
  baseHost: string;
  emailHourlyCap: number;
  tenantDailyCap: number;
};

/** A match as stored: `hydrateCandidates` hides restricted content before anything is sent. */
type ConfirmedNotificationCandidate = {
  traceId: string;
  input: string | null;
  output: string | null;
  fullTrace: TraceRecord;
};

function fallbackTrace(input: {
  projectId: string;
  traceId: string;
  occurredAt: number;
}): TraceRecord {
  return {
    trace_id: input.traceId,
    project_id: input.projectId,
    metadata: {},
    timestamps: {
      started_at: input.occurredAt,
      inserted_at: input.occurredAt,
      updated_at: input.occurredAt,
    },
    spans: [],
  };
}

export class TriggerSettlementNotificationService {
  private readonly email: TriggerSettlementEmailService;
  private readonly slack: TriggerSettlementSlackService;
  private readonly ceiling: TriggerNotifyCeilingService;
  private readonly subjects: TriggerSettlementSubjectGateService;

  private constructor(private readonly composition: NotificationComposition) {
    this.email = TriggerSettlementEmailService.create(composition);
    this.slack = TriggerSettlementSlackService.create(composition);
    this.ceiling = TriggerNotifyCeilingService.create(composition);
    this.subjects = TriggerSettlementSubjectGateService.create(composition);
  }

  static create(composition: NotificationComposition): TriggerSettlementNotificationService {
    return new TriggerSettlementNotificationService(composition);
  }

  async dispatch(input: {
    projectId: string;
    triggerId: string;
    traceIds: string[];
    /** Traces the micro-batch matched in ClickHouse: not confirmed again in memory. */
    confirmedTraceIds?: readonly string[];
    /** The digest of the query each trace was checked against. */
    checkedQueries?: Readonly<Record<string, string>>;
    messageKey: string;
  }): Promise<void> {
    const trigger = await this.tryGetTrigger(input);
    if (!trigger) {
      return;
    }
    const skip = await this.subjects.classifySkip({ ...input, trigger, intent: "notify" });
    if (skip) return;

    const project = await this.composition.projects.findById(input.projectId);
    if (!project) {
      throw new DispatchError({
        message: `project ${input.projectId} not found at dispatch time`,
        retryable: false,
      });
    }
    if (await this.composition.holds.isHeld(trigger)) return;

    const confirmed = await this.confirmCandidates(input, trigger);
    if (confirmed.length === 0) {
      return;
    }

    const { listed: candidates, unlisted } = await this.ceiling.split({
      projectId: input.projectId,
      triggerId: trigger.id,
      candidates: confirmed,
    });
    const noticeOnly = candidates.length === 0 && unlisted > 0;
    if (noticeOnly && (await this.ceiling.noticeSentToday({ ...input, unlisted }))) return;
    const triggerData = await this.hydrateCandidates(input.projectId, candidates);
    const context = () => this.templateContext({ trigger, project, triggerData, unlisted });

    const result = await this.send({
      trigger,
      triggerData,
      projectSlug: project.slug,
      projectId: input.projectId,
      messageKey: input.messageKey,
      context,
    });

    if (noticeOnly && result.didSend) await this.ceiling.recordNoticeSent(input);
    await this.claimCandidates({
      projectId: input.projectId,
      trigger,
      traceIds: candidates.map(({ traceId }) => traceId),
    });

    await this.completeDispatch({
      projectId: input.projectId,
      trigger,
      digestSize: confirmed.length,
      result,
    });
  }

  private async hydrateCandidates(
    projectId: string,
    candidates: ConfirmedNotificationCandidate[],
  ): Promise<SettlementNotificationCandidate[]> {
    const contents = await Promise.all(
      candidates.map(async (candidate) => {
        const { traceId, fullTrace: fallback } = candidate;
        const fullTrace = await this.readTrace({ projectId, traceId, fallback });
        const { metadata, events: trackedEvents, spans } = fullTrace;
        return { ...candidate, fullTrace, metadata, trackedEvents, spans };
      }),
    );
    const readable = await this.composition.traces.hideRestrictedContent({ projectId, contents });

    return readable.map(
      ({ traceId, input, output, fullTrace, metadata, trackedEvents, spans }) => ({
        traceId,
        input: input ?? "",
        output: output ?? "",
        projectId,
        fullTrace: { ...fullTrace, metadata, events: trackedEvents, spans },
      }),
    );
  }

  private templateContext({
    trigger,
    project,
    triggerData,
    unlisted,
  }: {
    trigger: TriggerSummary;
    project: { name: string; slug: string };
    triggerData: SettlementNotificationCandidate[];
    unlisted: number;
  }): TemplateContext {
    return buildTemplateContext({
      trigger: { id: trigger.id, name: trigger.name, alertType: trigger.alertType },
      project,
      baseHost: this.composition.baseHost,
      matches: this.templateMatches(triggerData),
      unlisted,
      unlistedTracesUrl: buildUnlistedTracesUrl({
        projectUrl: `${this.composition.baseHost}/${project.slug}`,
        filterQuery: trigger.filterQuery,
      }),
    });
  }

  private async completeDispatch(input: {
    projectId: string;
    trigger: TriggerSummary;
    digestSize: number;
    result: { didSend: boolean; dropReason?: string };
  }): Promise<void> {
    const fields = {
      projectId: input.projectId,
      triggerId: input.trigger.id,
      action: input.trigger.action,
      cadence: input.trigger.notificationCadence,
    };
    if (!input.result.didSend) {
      logger.info(
        { ...fields, dropReason: input.result.dropReason },
        "Notify digest dropped (no recipients or over cap) — claimed but not sent",
      );

      return;
    }

    await this.updateLastRun(input.trigger, input.projectId);
    logger.info({ ...fields, digestSize: input.digestSize }, "Notify digest dispatched");
  }

  private async tryGetTrigger(input: {
    projectId: string;
    triggerId: string;
    traceIds: string[];
  }): Promise<TriggerSummary | null> {
    const triggers = await this.composition.automation.findActiveTraceTriggersForProject(
      input.projectId,
    );
    const trigger = triggers.find(({ id }) => id === input.triggerId) ?? null;
    if (!trigger) {
      logger.info(
        {
          projectId: input.projectId,
          triggerId: input.triggerId,
          batchSize: input.traceIds.length,
        },
        "Trigger gone / deactivated since match — dropping digest",
      );
    }

    return trigger;
  }

  private async confirmCandidates(
    input: {
      projectId: string;
      triggerId: string;
      traceIds: string[];
      confirmedTraceIds?: readonly string[];
      checkedQueries?: Readonly<Record<string, string>>;
    },
    trigger: TriggerSummary,
  ) {
    const candidates: ConfirmedNotificationCandidate[] = [];
    const confirmedByMicrobatch = new Set(input.confirmedTraceIds ?? []);

    for (const traceId of new Set(input.traceIds)) {
      const foldState = await this.composition.traces.findSummary({
        projectId: input.projectId,
        traceId,
      });
      if (!foldState) {
        logger.debug(
          { projectId: input.projectId, triggerId: input.triggerId, traceId },
          "Trace fold gone before dispatch — skipping match",
        );
        continue;
      }

      const confirmed = await this.composition.confirmation.confirms({
        trigger,
        projectId: input.projectId,
        traceId,
        foldState,
        ...(confirmedByMicrobatch.has(traceId) ? { confirmedBy: "microbatch" as const } : {}),
        checkedQuery: input.checkedQueries?.[traceId],
      });
      if (!confirmed) {
        logger.debug(
          { projectId: input.projectId, triggerId: input.triggerId, traceId },
          "Trace no longer matches the trigger at dispatch — skipping match",
        );
        continue;
      }

      const alreadySent = await this.composition.automation.isSendClaimed({
        triggerId: input.triggerId,
        traceId,
        projectId: input.projectId,
      });
      if (alreadySent) {
        logger.debug(
          { projectId: input.projectId, triggerId: input.triggerId, traceId },
          "Trace already notified for this trigger — skipping match",
        );
        continue;
      }

      candidates.push({
        traceId,
        input: foldState.computedInput,
        output: foldState.computedOutput,
        fullTrace: fallbackTrace({
          projectId: input.projectId,
          traceId,
          occurredAt: foldState.occurredAt,
        }),
      });
    }

    return candidates;
  }

  private async readTrace(input: {
    projectId: string;
    traceId: string;
    fallback: TraceRecord;
  }): Promise<TraceRecord> {
    try {
      return await this.composition.traces.getById({
        projectId: input.projectId,
        traceId: input.traceId,
      });
    } catch (error) {
      if (error instanceof TraceNotFoundError) {
        return input.fallback;
      }

      // A process that composes no full-record read still notifies. The record
      // ENRICHES a candidate the fold state already produced — it supplies the
      // metadata a custom template can interpolate and the event list a Slack
      // digest lists — so losing it costs those fields, while failing here
      // would cost the notification itself.
      if (error instanceof AutomationTraceRecordUnavailableError) {
        logger.debug(
          { projectId: input.projectId, traceId: input.traceId },
          "This process composes no full trace read; the digest continues on the settled fold state alone",
        );

        return input.fallback;
      }

      throw error;
    }
  }

  private templateMatches(triggerData: SettlementNotificationCandidate[]): TemplateMatchInput[] {
    return triggerData.map(({ traceId, input, output, fullTrace }) => ({
      traceId,
      input,
      output,
      metadata: fullTrace.metadata,
    }));
  }

  private async send(input: {
    trigger: TriggerSummary;
    triggerData: SettlementNotificationCandidate[];
    projectSlug: string;
    projectId: string;
    messageKey: string;
    context: () => TemplateContext;
  }): Promise<{ didSend: boolean; dropReason?: string }> {
    switch (input.trigger.action) {
      case "SEND_EMAIL":
        return this.email.send(input);
      case "SEND_SLACK_MESSAGE":
        await this.slack.send(input);
        return { didSend: true };
      case "SEND_WEBHOOK":
        await this.sendWebhook(input);
        return { didSend: true };
      default:
        throw new DispatchError({
          message: `notify digest cannot dispatch action ${input.trigger.action} — match subscriber misrouted`,
          retryable: false,
        });
    }
  }

  private async sendWebhook(input: {
    trigger: TriggerSummary;
    projectId: string;
    messageKey: string;
    context: () => TemplateContext;
  }): Promise<void> {
    let params;
    try {
      params = this.composition.webhooks.parseStored(input.trigger.actionParams);
    } catch {
      throw new InvalidActionParamsError(
        storedActionParamsMessage({ triggerName: input.trigger.name, action: "SEND_WEBHOOK" }),
      );
    }

    // A JSON content type is checked and falls back to the default envelope; any other is sent
    // exactly as it renders (ADR-040 §2).
    const contentType = params.contentType ?? DEFAULT_WEBHOOK_CONTENT_TYPE;
    const rendered = await renderWebhookBody({
      template: params.bodyTemplate,
      context: input.context(),
      contentType,
    });
    const eventId = `evt_${createHash("sha256").update(input.messageKey).digest("hex").slice(0, 32)}`;
    await this.composition.delivery.sendWebhook({
      projectId: input.projectId,
      triggerId: input.trigger.id,
      eventId,
      url: params.url,
      method: params.method,
      headers: this.composition.webhooks.decryptHeaders(params),
      signingSecrets: this.composition.webhooks.decryptSigningSecrets(
        params,
        this.composition.clock.now(),
      ),
      body: rendered.body,
      contentType,
      triggerName: input.trigger.name,
    });
  }

  private async claimCandidates(input: {
    projectId: string;
    trigger: TriggerSummary;
    traceIds: string[];
  }): Promise<void> {
    for (const traceId of input.traceIds) {
      try {
        await this.composition.automation.claimSend({
          triggerId: input.trigger.id,
          traceId,
          projectId: input.projectId,
        });
      } catch (error) {
        this.capturePostDispatch(error, {
          projectId: input.projectId,
          triggerId: input.trigger.id,
          traceId,
          phase: "claimSend-post-dispatch",
        });
      }
    }
  }

  private async updateLastRun(trigger: TriggerSummary, projectId: string): Promise<void> {
    try {
      await this.composition.automation.updateLastRunAt({
        triggerId: trigger.id,
        projectId,
      });
    } catch (error) {
      this.capturePostDispatch(error, {
        projectId,
        triggerId: trigger.id,
        phase: "updateLastRunAt-post-dispatch",
      });
    }
  }

  private capturePostDispatch(error: unknown, context: Record<string, unknown>): void {
    const handled = error instanceof Error ? error : new Error(String(error));
    logger.warn({ ...context, error: handled.message }, "Post-dispatch bookkeeping failed");
    this.composition.observability.capture(handled, context);
  }
}
