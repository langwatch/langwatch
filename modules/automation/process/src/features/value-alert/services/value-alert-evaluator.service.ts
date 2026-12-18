import { createHash } from "node:crypto";

import type { AnalyticsApi, LangWatchQLQueryResult } from "@langwatch/analytics-contract";
import {
  buildGraphAlertTemplateContext,
  parseValueAlertRule,
  TRIGGER_VALUE_COLUMN,
  type EvaluationSkipCode,
  type GraphTriggerEvaluationResult,
  type GraphTriggerEvaluationStatus,
  type Trigger,
  type TriggerLatestEvaluation,
  type TriggerMatchPlan,
  type TriggerValueOutput,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import { HandledError, isHandledTransientRefusal } from "@langwatch/handled-error";
import { toDate, type Instant } from "@langwatch/time";

import type { AutomationGraphNotifier } from "../../../channels/automation-graph-alert.channel.ts";
import type { AutomationClock } from "../../../repositories/automation.repositories.ts";
import type { TriggerRepository } from "../../../repositories/trigger.repository.ts";
import type { ValueAlertIncidentRepository } from "../../../repositories/value-alert-incident.repository.ts";
import {
  decideValueAlertGroup,
  valueAlertGroupsOf,
  valueAlertMetricLabel,
  valueAlertStatement,
  valueAlertWindow,
  type ValueAlertGroup,
  type ValueAlertGroupDecision,
} from "../../../rules/value-alert.rules.ts";
import type {
  AutomationLogger,
  AutomationProjectDirectory,
} from "../../../services/automation.service.ts";
import type { TriggerLatestEvaluationService } from "../../../services/trigger-latest-evaluation.service.ts";
import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";
import type { AutomationDispatchError } from "../../graph-alert/services/automation-graph-activity.service.ts";
import type { SlackDestinationService } from "../../slack/services/slack-destination.service.ts";

export type ValueAlertEvaluatorDeps = Readonly<{
  triggers: Pick<TriggerRepository, "findById" | "updateLastRunAt">;
  /** Where the evaluation a value alert follows up on stands: gone or paused skips the check. */
  monitorGate: Pick<TriggerMonitorGateService, "classify">;
  incidents: ValueAlertIncidentRepository;
  analytics: Pick<
    AnalyticsApi,
    "executeLangWatchQL" | "resolveApiKeyRunCaller" | "resolveProjectProtections"
  >;
  projects: AutomationProjectDirectory;
  notifier: AutomationGraphNotifier;
  slackDestinations: Pick<SlackDestinationService, "findSlackDestination">;
  dispatchErrors: AutomationDispatchError;
  latestEvaluations: Pick<TriggerLatestEvaluationService, "record">;
  clock: AutomationClock;
  logger: AutomationLogger;
  baseHost: string;
}>;

type Request = Readonly<{ triggerId: string; projectId: string }>;

type Check = Readonly<{
  request: Request;
  trigger: Trigger;
  query: string;
  plan: TriggerMatchPlan;
  rule: ValueAlertRule;
  output: TriggerValueOutput;
  now: Instant;
  window: { start: Instant; end: Instant };
}>;

/** Ordered by what one check reports when its groups decided different things. */
const VERDICT_ORDER: readonly ValueAlertGroupDecision[] = [
  "not_delivered",
  "fire",
  "already_firing",
  "resolve",
  "cooling_down",
  "not_breached",
  "not_enough_results",
];

/**
 * Checks one alert on a query's value: runs its statement over its window as the project, then
 * opens, keeps or resolves one incident per group (spec: trigger-query-value-alerts.feature).
 */
export class ValueAlertEvaluatorService {
  static create(deps: ValueAlertEvaluatorDeps): ValueAlertEvaluatorService {
    return new ValueAlertEvaluatorService(deps);
  }

  private constructor(private readonly deps: ValueAlertEvaluatorDeps) {}

  async evaluate(request: Request): Promise<GraphTriggerEvaluationResult> {
    const ready = await this.prepare(request);
    if ("status" in ready) {
      await this.record({ result: ready });
      return ready;
    }
    const result = await this.check(ready);
    await this.deps.triggers.updateLastRunAt(request);
    await this.record({ result, check: ready });
    return result;
  }

  private async prepare(request: Request): Promise<Check | GraphTriggerEvaluationResult> {
    const trigger = await this.deps.triggers.findById(request);
    if (!trigger || trigger.deleted) return this.skip({ request, skipCode: "subject_missing" });
    if (!trigger.active) return this.skip({ request, skipCode: "inactive" });
    const subject = await this.subjectSkip({ request, trigger });
    if (subject) return subject;
    const plan = trigger.matchPlan;
    const output = plan?.shape === "value" ? plan.value : undefined;
    const rule = parseValueAlertRule(trigger.actionParams);
    if (!trigger.query || !plan || !output || !rule) {
      return this.skip({ request, skipCode: "incomplete_configuration" });
    }
    const now = this.deps.clock.now();
    return {
      request,
      trigger,
      query: trigger.query,
      plan,
      rule,
      output,
      now,
      window: valueAlertWindow({ now, timePeriod: rule.timePeriod }),
    };
  }

  /**
   * A value alert following up on an evaluation that is gone, or paused and so producing no
   * results, is skipped before its statement runs: its open incident is held, and no data never
   * reads as a breach.
   */
  private async subjectSkip({
    request,
    trigger,
  }: {
    request: Request;
    trigger: Trigger;
  }): Promise<GraphTriggerEvaluationResult | undefined> {
    if (!trigger.monitorId) return undefined;
    const states = await this.deps.monitorGate.classify({
      projectId: request.projectId,
      triggers: [trigger],
    });
    const state = states.get(trigger.id);
    if (state === "missing") return this.skip({ request, skipCode: "subject_missing" });
    if (state === "paused") return this.skip({ request, skipCode: "evaluation_paused" });
    return undefined;
  }

  private async check(check: Check): Promise<GraphTriggerEvaluationResult> {
    const result = await this.run(check);
    if ("status" in result) return result;
    const groups = valueAlertGroupsOf({ rows: result.rows, output: check.output });
    if (groups.kind === "too_large") {
      return this.skip({ request: check.request, skipCode: "result_too_large", check });
    }
    const [open, resolved] = await Promise.all([
      this.deps.incidents.findOpen(check.request),
      this.deps.incidents.findResolvedSince({
        ...check.request,
        since: check.now.subtract({ minutes: check.rule.cooldownMinutes }),
      }),
    ]);
    const decided: { group: ValueAlertGroup; decision: ValueAlertGroupDecision }[] = [];
    for (const group of groups.groups) {
      const incident = open.find((row) => row.groupKey === group.key);
      const lastResolvedAt = resolved
        .filter((row) => row.groupKey === group.key)
        .reduce<Instant | null>(
          (latest, row) =>
            latest === null || row.resolvedAt.epochMilliseconds > latest.epochMilliseconds
              ? row.resolvedAt
              : latest,
          null,
        );
      const decision = decideValueAlertGroup({
        group,
        rule: check.rule,
        isOpen: incident !== undefined,
        lastResolvedAt,
        now: check.now,
      });
      decided.push({ group, decision: await this.act({ check, group, decision, incident }) });
    }
    return this.summarise({ check, decided });
  }

  /** The statement over the window, as the project; a refusal is the author's to fix. */
  private async run(check: Check): Promise<LangWatchQLQueryResult | GraphTriggerEvaluationResult> {
    const { projectId } = check.request;
    try {
      const [project, protections] = await Promise.all([
        this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
        this.deps.analytics.resolveProjectProtections({ projectId }),
      ]);
      return await this.deps.analytics.executeLangWatchQL({
        project,
        protections,
        sql: valueAlertStatement({ sql: check.query, plan: check.plan }),
        rateBudget: "alert_sweep",
        timeWindow: {
          start: toDate(check.window.start).toISOString(),
          end: toDate(check.window.end).toISOString(),
        },
      });
    } catch (error) {
      if (isSweepBudgetSpent(error)) {
        this.deps.logger.warn(
          { projectId, triggerId: check.request.triggerId },
          "value alert check skipped: the project's alert sweep budget is spent this minute",
        );
        return this.skip({ request: check.request, skipCode: "sweep_budget_spent", check });
      }
      if (!isRefusal(error)) throw error;
      this.deps.logger.warn(
        { projectId, triggerId: check.request.triggerId, code: error.code },
        "value alert query refused; the check is skipped until the query is fixed",
      );
      return this.skip({ request: check.request, skipCode: "query_refused", check });
    }
  }

  private async act({
    check,
    group,
    decision,
    incident,
  }: {
    check: Check;
    group: ValueAlertGroup;
    decision: ValueAlertGroupDecision;
    incident: { id: string } | undefined;
  }): Promise<ValueAlertGroupDecision> {
    if (decision === "resolve" && incident) {
      await this.deps.incidents.markResolved({
        id: incident.id,
        projectId: check.request.projectId,
        now: check.now,
      });
    }
    if (decision !== "fire") return decision;
    return this.fire({ check, group });
  }

  private async fire({
    check,
    group,
  }: {
    check: Check;
    group: ValueAlertGroup;
  }): Promise<ValueAlertGroupDecision> {
    const { request, trigger } = check;
    const project = await this.deps.projects.findById(request.projectId);
    if (!project) return "not_breached";
    const destination = await this.slackDestination(trigger);
    // The fire follows the group's last resolved incident, so a retry of it keeps its digest.
    const previous = await this.deps.incidents.findLastResolvedId({
      ...request,
      groupKey: group.key,
    });
    const claim = await this.deps.incidents.claimOpen({ ...request, groupKey: group.key });
    if (claim === "already-claimed") return "already_firing";
    try {
      const sent = await this.deps.notifier.dispatch({
        trigger,
        project,
        context: this.context({ check, group, project }),
        recipients: readRecipients(trigger.actionParams),
        slackWebhook: destination.slackWebhook,
        botDestination: destination.botDestination,
        fireDigest: createHash("sha256")
          .update(`${trigger.id}:value:${group.key}:${previous ?? "genesis"}`)
          .digest("hex")
          .slice(0, 16),
      });
      if (sent.didSend) return "fire";
      await this.deps.incidents.deleteOpenClaim({ id: claim.id, projectId: request.projectId });
      return "not_breached";
    } catch (error) {
      return this.notDelivered({ check, claimId: claim.id, error });
    }
  }

  /**
   * A failed notification is recorded as this check's outcome instead of failing the sweep, so it
   * is tried again at the alert's next due check rather than on every sweep tick. A retryable
   * failure frees the claim for that retry; a terminal one keeps the incident open.
   */
  private async notDelivered({
    check,
    claimId,
    error,
  }: {
    check: Check;
    claimId: string;
    error: unknown;
  }): Promise<ValueAlertGroupDecision> {
    const { projectId, triggerId } = check.request;
    if (!this.deps.dispatchErrors.isTerminal(error)) {
      await this.deps.incidents.deleteOpenClaim({ id: claimId, projectId });
    }
    this.deps.logger.warn(
      { projectId, triggerId, error: error instanceof Error ? error.message : String(error) },
      "value alert notification failed; the next due check tries again",
    );
    return "not_delivered";
  }

  /** Where a Slack alert posts; one with nowhere to post dead-letters, as a graph alert does. */
  private async slackDestination(trigger: Trigger): Promise<{
    botDestination: { token: string; channel: string } | null;
    slackWebhook: string | null;
  }> {
    if (trigger.action !== "SEND_SLACK_MESSAGE") {
      const webhook = trigger.actionParams.slackWebhook;
      return { botDestination: null, slackWebhook: typeof webhook === "string" ? webhook : null };
    }
    const [destination] = await this.deps.slackDestinations.findSlackDestination({
      projectId: trigger.projectId,
      actionParams: trigger.actionParams,
    });
    if (destination?.kind === "webhook") {
      return { botDestination: null, slackWebhook: destination.url };
    }
    if (destination?.kind === "bot" && destination.channel) {
      return {
        botDestination: { token: destination.token, channel: destination.channel },
        slackWebhook: null,
      };
    }
    throw this.deps.dispatchErrors.createTerminal(
      `Slack delivery for alert "${trigger.name}" has no usable connection: it is missing its token or channel, so the alert cannot be delivered.`,
    );
  }

  private context({
    check,
    group,
    project,
  }: {
    check: Check;
    group: ValueAlertGroup;
    project: { id: string; name: string; slug: string };
  }) {
    return buildGraphAlertTemplateContext({
      trigger: {
        id: check.trigger.id,
        name: check.trigger.name,
        alertType: check.trigger.alertType,
      },
      graph: { id: "", name: check.trigger.name, url: this.watchedUrl({ check, project }) },
      metric: {
        label: valueAlertMetricLabel({ statement: check.query, groupLabel: group.label }),
        seriesName: TRIGGER_VALUE_COLUMN,
      },
      condition: {
        operator: check.rule.operator,
        threshold: check.rule.threshold,
        timePeriodMinutes: check.rule.timePeriod,
      },
      currentValue: group.value ?? 0,
      window: check.window,
      occurredAt: check.now,
      reason: "scheduled-check",
      project,
      baseHost: this.deps.baseHost,
    });
  }

  /** The page the alert watches: its online evaluation, or the project's automations. */
  private watchedUrl({ check, project }: { check: Check; project: { slug: string } }): string {
    const projectUrl = `${this.deps.baseHost}/${project.slug}`;
    const { monitorId } = check.trigger;
    return monitorId
      ? `${projectUrl}/online-evaluations/${monitorId}`
      : `${projectUrl}/automations`;
  }

  private summarise({
    check,
    decided,
  }: {
    check: Check;
    decided: { group: ValueAlertGroup; decision: ValueAlertGroupDecision }[];
  }): GraphTriggerEvaluationResult {
    const top = VERDICT_ORDER.flatMap((decision) =>
      decided.filter((entry) => entry.decision === decision),
    )[0];
    const condition = conditionOf(check.rule);
    const base = { ...check.request, reason: "scheduled-check" as const, condition };
    if (!top) return { ...base, status: "not_breached" };
    const value = top.group.value ?? undefined;
    if (top.decision === "not_enough_results" || top.decision === "cooling_down") {
      return { ...base, status: "skipped", skipCode: top.decision, value };
    }
    const status: Record<typeof top.decision, GraphTriggerEvaluationStatus> = {
      fire: "fired",
      already_firing: "already_firing",
      resolve: "resolved",
      not_breached: "not_breached",
      not_delivered: "not_delivered",
    };
    return {
      ...base,
      status: status[top.decision],
      value,
      ...(top.decision === "fire" ? { didSend: true } : {}),
      ...(top.group.label === "" ? {} : { detail: top.group.label }),
    };
  }

  private skip({
    request,
    skipCode,
    check,
  }: {
    request: Request;
    skipCode: EvaluationSkipCode;
    check?: Check;
  }): GraphTriggerEvaluationResult {
    return {
      ...request,
      reason: "scheduled-check",
      status: "skipped",
      skipCode,
      ...(check ? { condition: conditionOf(check.rule) } : {}),
    };
  }

  /** One write per check; a failed record never breaks the alert (the service logs it). */
  private async record({
    result,
    check,
  }: {
    result: GraphTriggerEvaluationResult;
    check?: Check;
  }): Promise<void> {
    const evaluation: TriggerLatestEvaluation = {
      triggerId: result.triggerId,
      projectId: result.projectId,
      evaluatedAt: toDate(check?.now ?? this.deps.clock.now()),
      verdict: result.status,
      observedValue: result.value ?? null,
      threshold: result.condition?.threshold ?? null,
      operator: result.condition?.operator ?? null,
      timePeriodMinutes: result.condition?.timePeriodMinutes ?? null,
      skipCode: result.skipCode ?? null,
    };
    await this.deps.latestEvaluations.record(evaluation);
  }
}

function conditionOf(rule: ValueAlertRule) {
  return { threshold: rule.threshold, operator: rule.operator, timePeriodMinutes: rule.timePeriod };
}

function readRecipients(actionParams: Record<string, unknown>): string[] {
  const members = actionParams.members;
  return Array.isArray(members) ? members.filter((m): m is string => typeof m === "string") : [];
}

/** The alert sweep's own LangWatchQL window refused the run: skipped, never retried at once. */
function isSweepBudgetSpent(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "lwql_rate_limited";
}

/** A refusal of the statement itself, which a retry cannot fix; anything else is retried. */
function isRefusal(error: unknown): error is HandledError {
  if (!HandledError.isHandled(error) || isHandledTransientRefusal(error)) return false;
  return error.httpStatus < 500 && error.httpStatus !== 429;
}
