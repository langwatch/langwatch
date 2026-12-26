import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type AnomalyRule,
  evaluateSpendSpike,
  safeParseSpendSpikeThresholdConfig,
  type SpendSpikeEvaluationResult,
} from "@langwatch/enterprise-governance-contract";
import { PROJECT_KIND, type ProjectApi } from "@langwatch/project-contract";
import { type Instant, nowInstant, toDate } from "@langwatch/time";

import type {
  AnomalySpendReader,
  AnomalySpendSourceFilter,
} from "../repositories/governance.repositories.ts";
import type { SpendSpikeAnomalyRepository } from "../repositories/spend-spike-anomaly.repository.ts";
import type { AnomalyAlertDispatcherService } from "./anomaly-alert-dispatcher.service.ts";
import type { GovernanceDiagnosticsSink } from "./governance-policy.service.ts";
import { silentGovernanceDiagnostics } from "./governance-policy.service.ts";

const BASELINE_WINDOWS = 6;

export type SpendSpikeEvaluationSummary = {
  rulesEvaluated: number;
  alertsFired: number;
  skipped: Record<string, number>;
};

export class SpendSpikeAnomalyEvaluatorService {
  private readonly repository: SpendSpikeAnomalyRepository;
  private readonly standing: Pick<AuthzApi, "getStanding">;
  private readonly projects: Pick<ProjectApi, "findInternal">;
  private readonly spend: AnomalySpendReader | undefined;
  private readonly dispatcher: AnomalyAlertDispatcherService;
  private readonly diagnostics: GovernanceDiagnosticsSink;

  private constructor({
    repository,
    standing,
    projects,
    spend,
    dispatcher,
    diagnostics,
  }: {
    repository: SpendSpikeAnomalyRepository;
    standing: Pick<AuthzApi, "getStanding">;
    projects: Pick<ProjectApi, "findInternal">;
    spend: AnomalySpendReader | undefined;
    dispatcher: AnomalyAlertDispatcherService;
    diagnostics: GovernanceDiagnosticsSink;
  }) {
    this.repository = repository;
    this.standing = standing;
    this.projects = projects;
    this.spend = spend;
    this.dispatcher = dispatcher;
    this.diagnostics = diagnostics;
  }

  static create(options: {
    repository: SpendSpikeAnomalyRepository;
    standing: Pick<AuthzApi, "getStanding">;
    projects: Pick<ProjectApi, "findInternal">;
    spend?: AnomalySpendReader;
    dispatcher: AnomalyAlertDispatcherService;
    diagnostics?: GovernanceDiagnosticsSink;
  }): SpendSpikeAnomalyEvaluatorService {
    return new SpendSpikeAnomalyEvaluatorService({
      repository: options.repository,
      standing: options.standing,
      projects: options.projects,
      spend: options.spend,
      dispatcher: options.dispatcher,
      diagnostics: options.diagnostics ?? silentGovernanceDiagnostics,
    });
  }

  async evaluateAll(input: { now?: Instant } = {}): Promise<SpendSpikeEvaluationSummary> {
    const now = input.now ?? nowInstant();
    const rules = await this.repository.findActiveRules();
    const skipped: Record<string, number> = {};
    let alertsFired = 0;
    const standings = new Map<string, Promise<boolean>>();

    for (const rule of rules) {
      try {
        // One read per organisation, however many rules it has.
        const stands = standings.get(rule.organizationId) ?? this.organizationStands(rule);
        standings.set(rule.organizationId, stands);
        if (!(await stands)) {
          skipped.skip_suspended = (skipped.skip_suspended ?? 0) + 1;
          continue;
        }
        const result = await this.evaluateRule(rule, now);
        if (result.decision === "fire") {
          await this.persistAndDispatch(rule, result);
          alertsFired += 1;
        } else {
          skipped[result.decision] = (skipped[result.decision] ?? 0) + 1;
        }
      } catch (error) {
        this.diagnostics.warn("Spend spike rule evaluation failed", {
          ruleId: rule.id,
          organizationId: rule.organizationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { rulesEvaluated: rules.length, alertsFired, skipped };
  }

  /** A suspended organisation's rules read nothing and alert nobody (ADR-209). */
  private async organizationStands({
    organizationId,
  }: Pick<AnomalyRule, "organizationId">): Promise<boolean> {
    const standing = await this.standing.getStanding({ organizationId, userId: null });
    return standing.organization;
  }

  private async evaluateRule(rule: AnomalyRule, now: Instant): Promise<SpendSpikeEvaluationResult> {
    const parsed = safeParseSpendSpikeThresholdConfig(rule.thresholdConfig);
    if (!parsed.ok) {
      this.diagnostics.warn("Spend spike rule has invalid threshold configuration", {
        ruleId: rule.id,
        organizationId: rule.organizationId,
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });

      return SpendSpikeAnomalyEvaluatorService.noDataResult({
        rule,
        windowEnd: now,
        decision: "skip_invalid_config",
        reason: "thresholdConfig failed strict validation — rule is quarantined until repaired",
      });
    }

    const windowMs = parsed.data.windowSec * 1_000;
    const windowEnd = now;
    const windowStart = now.subtract({ milliseconds: windowMs });
    const baselineStart = windowStart.subtract({ milliseconds: BASELINE_WINDOWS * windowMs });
    const tenantId = (
      await this.projects.findInternal({
        organizationId: rule.organizationId,
        kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      })
    )?.id;
    if (!tenantId) {
      return SpendSpikeAnomalyEvaluatorService.noDataResult({
        rule,
        windowEnd: now,
        decision: "skip_no_data",
        reason: "Organization has no governance tenant",
        windowStart,
      });
    }

    if (!this.spend) {
      return SpendSpikeAnomalyEvaluatorService.noDataResult({
        rule,
        windowEnd: now,
        decision: "skip_no_data",
        reason: "Spend storage is not configured",
        windowStart,
      });
    }

    const totals = await this.spend.findSpendTotals({
      tenantId,
      windowStart,
      windowEnd,
      baselineStart,
      sourceFilter: SpendSpikeAnomalyEvaluatorService.sourceFilterFor(rule),
    });
    const hasOpenAlertInWindow = await this.repository.hasOpenAlert({
      ruleId: rule.id,
      since: windowStart,
    });

    return evaluateSpendSpike({
      ruleId: rule.id,
      organizationId: rule.organizationId,
      config: parsed.data,
      currentSpendUsd: totals.currentSpend,
      baselineSpendUsd: totals.baselineSpend / BASELINE_WINDOWS,
      hasOpenAlertInWindow,
      windowStart: toDate(windowStart),
      windowEnd: toDate(windowEnd),
    });
  }

  private async persistAndDispatch(
    rule: AnomalyRule,
    result: SpendSpikeEvaluationResult,
  ): Promise<void> {
    const alert = await this.repository.createAlert({ rule, result });
    let dispatchTag: string;
    let dispatchOutcomes: unknown[] = [];
    try {
      const dispatch = await this.dispatcher.dispatchAlert({
        rule: {
          id: rule.id,
          name: rule.name,
          ruleType: rule.ruleType,
          severity: rule.severity,
          organizationId: rule.organizationId,
          destinationConfig: rule.destinationConfig,
        },
        alert,
      });
      dispatchTag = dispatch.dispatchTag;
      dispatchOutcomes = dispatch.outcomes;
    } catch (error) {
      dispatchTag = "failed_dispatcher_error";
      this.diagnostics.warn("Anomaly alert dispatcher failed", {
        ruleId: rule.id,
        alertId: alert.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    await this.repository.recordDispatch({
      alertId: alert.id,
      detail: {
        ...SpendSpikeAnomalyEvaluatorService.asRecord(alert.detail),
        dispatch: dispatchTag,
        dispatchOutcomes,
      },
    });
  }

  private static sourceFilterFor(rule: AnomalyRule): AnomalySpendSourceFilter {
    if (rule.scope === "source") {
      return { type: "source", id: rule.scopeId };
    }

    if (rule.scope === "source_type") {
      return { type: "source_type", id: rule.scopeId };
    }

    return { type: "all" };
  }

  private static noDataResult({
    rule,
    windowEnd,
    decision,
    reason,
    windowStart = windowEnd,
  }: {
    rule: AnomalyRule;
    windowEnd: Instant;
    decision: "skip_no_data" | "skip_invalid_config";
    reason: string;
    windowStart?: Instant;
  }): SpendSpikeEvaluationResult {
    return {
      ruleId: rule.id,
      organizationId: rule.organizationId,
      decision,
      reason,
      currentSpendUsd: 0,
      baselineSpendUsd: 0,
      windowStart: toDate(windowStart),
      windowEnd: toDate(windowEnd),
    };
  }

  private static asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }
}
