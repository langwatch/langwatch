import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type {
  GraphTriggerEvaluationReason,
  GraphTriggerEvaluationResult,
  TriggerSummary,
} from "@langwatch/automation-contract";

import type { AutomationNotificationDelivery } from "../../../channels/automation-notification-delivery.channel.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { CustomGraphRepository } from "../../../repositories/custom-graph.repository.ts";
import type { GraphTriggerSentRepository } from "../../../repositories/graph-trigger-sent.repository.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import { ActiveTriggerCacheService } from "../../../services/active-trigger-cache.service.ts";
import type { AutomationWebhookProvider } from "../../../services/automation-webhook-secrets.service.ts";
import type {
  AutomationProjectDirectory,
  AutomationLogger,
} from "../../../services/automation.service.ts";
import type { TriggerLatestEvaluationService } from "../../../services/trigger-latest-evaluation.service.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";
import type { AutomationEmailCapService } from "../../runaway/services/email-cap.service.ts";
import type { SlackDestinationService } from "../../slack/services/slack-destination.service.ts";
import type { AutomationGraphDelivery } from "./automation-graph-delivery.service.ts";
import { GraphAlertDispatchService } from "./graph-alert-dispatch.service.ts";
import { GraphTriggerEvaluatorService } from "./graph-trigger-evaluator.service.ts";

/**
 * Graph-alert dispatch: re-evaluate automations and send notifications via chosen
 * channels. Deliberately excludes heartbeat sweep and persistence-cap containment.
 */
export class AutomationGraphActivityService implements AutomationGraphActivity {
  static create(input: {
    triggers: TriggerRepository;
    customGraphs: CustomGraphRepository;
    graphTriggerSent: GraphTriggerSentRepository;
    /** The suppression, send-claim and webhook-log half a dispatched alert writes. */
    persistence: AutomationGraphDelivery;
    clock: AutomationClock;
    projects: AutomationProjectDirectory;
    analytics: Pick<AnalyticsApi, "getTimeseries">;
    /** The process's outbound transports: mail, Slack, webhook. */
    delivery: AutomationNotificationDelivery;
    webhooks: AutomationWebhookProvider;
    slackDestinations: SlackDestinationService;
    emailCaps: AutomationEmailCapService;
    logger: AutomationLogger;
    dispatchErrors: AutomationDispatchError;
    latestEvaluations: Pick<TriggerLatestEvaluationService, "record">;
    queryFlag: TriggerQueryFlag;
    baseHost: string;
    emailHourlyCap: number;
    tenantDailyCap: number;
  }): AutomationGraphActivityService {
    return new AutomationGraphActivityService(
      ActiveTriggerCacheService.create({ triggers: input.triggers, clock: input.clock }),
      GraphTriggerEvaluatorService.create({
        triggers: input.triggers,
        customGraphs: input.customGraphs,
        projects: input.projects,
        analytics: input.analytics,
        triggerSent: input.graphTriggerSent,
        notifier: GraphAlertDispatchService.create({
          persistence: input.persistence,
          emailCaps: input.emailCaps,
          delivery: input.delivery,
          webhooks: input.webhooks,
          clock: input.clock,
          emailHourlyCap: input.emailHourlyCap,
          tenantDailyCap: input.tenantDailyCap,
        }),
        logger: input.logger,
        slackDestinations: input.slackDestinations,
        dispatchErrors: input.dispatchErrors,
        latestEvaluations: input.latestEvaluations,
        queryFlag: input.queryFlag,
        clock: input.clock,
        baseHost: input.baseHost,
      }),
    );
  }

  private constructor(
    private readonly active: ActiveTriggerCacheService,
    private readonly evaluator: GraphTriggerEvaluatorService,
  ) {}

  getActiveGraphTriggersForProject(projectId: string): Promise<TriggerSummary[]> {
    return this.active.getActiveGraphTriggersForProject(projectId);
  }

  evaluateGraphTrigger(input: {
    triggerId: string;
    projectId: string;
    reason: GraphTriggerEvaluationReason;
  }): Promise<GraphTriggerEvaluationResult> {
    return this.evaluator.evaluate(input);
  }
}

/**
 * Two-method port for graph-alert real-time subscriber to avoid circular dependency on
 * full AutomationService; excludes heartbeat and persist-cap methods.
 */
export interface AutomationGraphActivity {
  /**
   * The project's active automations that watch a custom graph. Never a
   * REPORT-kind automation: a report is a schedule, not an alert, and
   * re-evaluating one on trace activity would fire it off calendar.
   */
  getActiveGraphTriggersForProject(projectId: string): Promise<TriggerSummary[]>;

  /**
   * Re-evaluates one graph automation and dispatches an alert if it
   * fired. Idempotent by its own open/resolve bookkeeping, since retry,
   * heartbeat sweep and manual re-run all land here for the same incident.
   */
  evaluateGraphTrigger(input: {
    triggerId: string;
    projectId: string;
    reason: GraphTriggerEvaluationReason;
  }): Promise<GraphTriggerEvaluationResult>;
}

/** Host transport semantics for retryable and terminal delivery failures. */
export abstract class AutomationDispatchError {
  abstract isTerminal(error: unknown): boolean;
  abstract createTerminal(message: string): unknown;
}
