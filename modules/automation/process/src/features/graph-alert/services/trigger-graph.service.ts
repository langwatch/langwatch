import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type {
  AutomationPersistCapBreach,
  GraphTriggerEvaluationReason,
  GraphTriggerEvaluationResult,
  GraphTriggerSweepCandidate,
} from "@langwatch/automation-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";

import type { AutomationGraphNotifier } from "../../../channels/automation-graph-alert.channel.ts";
import type { AutomationRunawayNotice } from "../../../channels/automation-runaway-notice.channel.ts";
import type { AutomationRunawayRepository } from "../../../repositories/automation-runaway.repository.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { CustomGraphRepository } from "../../../repositories/custom-graph.repository.ts";
import type { GraphTriggerSentRepository } from "../../../repositories/graph-trigger-sent.repository.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import type { AutomationLogger } from "../../../services/automation.service.ts";
import type { TriggerLatestEvaluationService } from "../../../services/trigger-latest-evaluation.service.ts";
import type { TriggerQueryFlag } from "../../../services/trigger-query-flag.service.ts";
import type { AutomationRunawaySignals } from "../../runaway/services/runaway-containment.service.ts";
import { RunawayContainmentService } from "../../runaway/services/runaway-containment.service.ts";
import type { AutomationSlackConnectionService } from "../../slack/services/automation-slack-connection.service.ts";
import type { SlackDestinationService } from "../../slack/services/slack-destination.service.ts";
import type { AutomationDispatchError } from "./automation-graph-activity.service.ts";
import { GraphTriggerEvaluatorService } from "./graph-trigger-evaluator.service.ts";
import { GraphTriggerHeartbeatService } from "./graph-trigger-heartbeat.service.ts";

/** Private graph-alert collaborator, assembled once with Automation's service. */
export class AutomationGraphService {
  private constructor(
    private readonly evaluator: GraphTriggerEvaluatorService,
    private readonly heartbeat: GraphTriggerHeartbeatService,
    private readonly containment: RunawayContainmentService,
  ) {}

  static create(input: {
    triggers: TriggerRepository;
    customGraphs: CustomGraphRepository;
    projects: ProjectApi;
    analytics: Pick<AnalyticsApi, "getTimeseries" | "findLastOccurredAt">;
    triggerSent: GraphTriggerSentRepository;
    notifier: AutomationGraphNotifier;
    logger: AutomationLogger;
    slackDestinations: SlackDestinationService;
    slackConnections: Pick<AutomationSlackConnectionService, "updateConnectionClaim">;
    dispatchErrors: AutomationDispatchError;
    latestEvaluations: Pick<TriggerLatestEvaluationService, "record">;
    queryFlag: TriggerQueryFlag;
    runaway: AutomationRunawayRepository & AutomationRunawayNotice & AutomationRunawaySignals;
    clock: AutomationClock;
    baseHost: string;
  }): AutomationGraphService {
    return new AutomationGraphService(
      GraphTriggerEvaluatorService.create({
        triggers: input.triggers,
        customGraphs: input.customGraphs,
        projects: input.projects,
        analytics: input.analytics,
        triggerSent: input.triggerSent,
        notifier: input.notifier,
        logger: input.logger,
        slackDestinations: input.slackDestinations,
        dispatchErrors: input.dispatchErrors,
        latestEvaluations: input.latestEvaluations,
        queryFlag: input.queryFlag,
        clock: input.clock,
        baseHost: input.baseHost,
      }),
      GraphTriggerHeartbeatService.create({
        triggers: input.triggers,
        triggerSent: input.triggerSent,
        analytics: input.analytics,
        logger: input.logger,
      }),
      RunawayContainmentService.create({
        runaway: input.runaway,
        clock: input.clock,
        triggers: input.triggers,
        slackConnections: input.slackConnections,
      }),
    );
  }

  evaluate(input: {
    triggerId: string;
    projectId: string;
    reason: GraphTriggerEvaluationReason;
  }): Promise<GraphTriggerEvaluationResult> {
    return this.evaluator.evaluate(input);
  }

  decideHeartbeat(input: { now: Instant }): Promise<GraphTriggerSweepCandidate[]> {
    return this.heartbeat.decide(input);
  }

  handlePersistCapBreach(input: AutomationPersistCapBreach): Promise<void> {
    return this.containment.handle(input);
  }
}
