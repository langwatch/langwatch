import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  AnomalyAlertDispatchRecord,
  AnomalyRule,
  SpendSpikeEvaluationResult,
} from "@langwatch/enterprise-governance-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { createGovernanceProjectApi } from "../../__tests__/testing.ts";
import type { AnomalyAlertHttpClient } from "../../channels/anomaly-alert.channel.ts";
import type {
  AnomalySpendReader,
  AnomalySpendSourceFilter,
} from "../../repositories/governance.repositories.ts";
import { SpendSpikeAnomalyRepository } from "../../repositories/spend-spike-anomaly.repository.ts";
import { AnomalyAlertDispatcherService } from "../anomaly-alert-dispatcher.service.ts";
import { SpendSpikeAnomalyEvaluatorService } from "../spend-spike-anomaly-evaluator.service.ts";

const NOW = new Date("2026-08-24T12:00:00.000Z");
const NOW_INSTANT = Temporal.Instant.from("2026-08-24T12:00:00.000Z");

function rule(overrides: Partial<AnomalyRule> = {}): AnomalyRule {
  return {
    id: "rule-1",
    organizationId: "organization-1",
    scope: "organization",
    scopeId: "organization-1",
    name: "Spend spike",
    description: null,
    severity: "warning",
    ruleType: "spend_spike",
    thresholdConfig: {
      windowSec: 3600,
      ratioVsBaseline: 2,
      minBaselineUsd: 1,
    },
    destinationConfig: {},
    status: "active",
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    createdById: "user-1",
    ...overrides,
  };
}

class MemoryAnomalyRepository extends SpendSpikeAnomalyRepository {
  readonly createAlert = vi.fn(
    async (input: {
      rule: AnomalyRule;
      result: SpendSpikeEvaluationResult;
    }): Promise<AnomalyAlertDispatchRecord> => ({
      id: "alert-1",
      triggerWindowStart: input.result.windowStart,
      triggerWindowEnd: input.result.windowEnd,
      triggerSpendUsd: String(input.result.currentSpendUsd),
      triggerEventCount: null,
      detail: { dispatch: "pending" },
      detectedAt: NOW,
    }),
  );
  readonly recordDispatch = vi.fn(async () => undefined);
  tenantId: string | null = "governance-project";
  hasOpen = false;

  constructor(private readonly rules: AnomalyRule[]) {
    super();
  }

  async findActiveRules(): Promise<AnomalyRule[]> {
    return this.rules;
  }

  async hasOpenAlert(): Promise<boolean> {
    return this.hasOpen;
  }
}

class FixedSpendReader implements AnomalySpendReader {
  readonly findSpendTotals = vi.fn(
    async (_input: {
      tenantId: string;
      windowStart: Instant;
      windowEnd: Instant;
      baselineStart: Instant;
      sourceFilter: AnomalySpendSourceFilter;
    }) => ({ currentSpend: 10, baselineSpend: 6 }),
  );
}

class SuccessfulHttp implements AnomalyAlertHttpClient {
  async post() {
    return { status: 200, ok: true, statusText: "OK" };
  }
}

function createService(
  repository: MemoryAnomalyRepository,
  spend: FixedSpendReader = new FixedSpendReader(),
  standsIn: (organizationId: string) => boolean = () => true,
) {
  const getStanding = vi.fn<AuthzApi["getStanding"]>(async ({ organizationId }) => ({
    person: true,
    organization: standsIn(organizationId),
  }));
  return {
    getStanding,
    service: SpendSpikeAnomalyEvaluatorService.create({
      standing: createApiFixture<AuthzApi>({ getStanding }),
      repository,
      projects: createGovernanceProjectApi(() => repository.tenantId),
      spend,
      dispatcher: AnomalyAlertDispatcherService.create({
        http: new SuccessfulHttp(),
        retryBackoffMs: 0,
      }),
    }),
    spend,
  };
}

describe("SpendSpikeAnomalyEvaluatorService", () => {
  it("persists a firing decision before recording dispatch", async () => {
    const repository = new MemoryAnomalyRepository([rule()]);
    const { service } = createService(repository);

    await expect(service.evaluateAll({ now: NOW_INSTANT })).resolves.toEqual({
      rulesEvaluated: 1,
      alertsFired: 1,
      skipped: {},
    });
    expect(repository.createAlert).toHaveBeenCalledOnce();
    expect(repository.recordDispatch).toHaveBeenCalledWith({
      alertId: "alert-1",
      detail: {
        dispatch: "log_only",
        dispatchOutcomes: [],
      },
    });
  });

  it("deduplicates an open alert before persistence", async () => {
    const repository = new MemoryAnomalyRepository([rule()]);
    repository.hasOpen = true;
    const { service } = createService(repository);

    const summary = await service.evaluateAll({ now: NOW_INSTANT });

    expect(summary.skipped).toEqual({ skip_dedup: 1 });
    expect(repository.createAlert).not.toHaveBeenCalled();
  });

  it("quarantines invalid stored configuration without reading spend", async () => {
    const repository = new MemoryAnomalyRepository([
      rule({ thresholdConfig: { window_sec: 3600 } }),
    ]);
    const { service, spend } = createService(repository);

    const summary = await service.evaluateAll({ now: NOW_INSTANT });

    expect(summary.skipped).toEqual({ skip_invalid_config: 1 });
    expect(spend.findSpendTotals).not.toHaveBeenCalled();
  });

  /** @scenario "A suspended organization's spend spike rules are passed over" */
  it("reads no spend and fires nothing for an organization nobody stands in", async () => {
    const repository = new MemoryAnomalyRepository([
      rule({ id: "rule-suspended", organizationId: "org-suspended" }),
      rule({ id: "rule-standing", organizationId: "org-standing" }),
    ]);
    const { service, spend } = createService(
      repository,
      new FixedSpendReader(),
      (organizationId) => organizationId !== "org-suspended",
    );

    await expect(service.evaluateAll({ now: NOW_INSTANT })).resolves.toEqual({
      rulesEvaluated: 2,
      alertsFired: 1,
      skipped: { skip_suspended: 1 },
    });
    expect(spend.findSpendTotals).toHaveBeenCalledOnce();
    expect(repository.createAlert).toHaveBeenCalledOnce();
    expect(repository.createAlert).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ ruleId: "rule-standing" }) }),
    );
  });

  it("reads an organization's standing once however many rules it has", async () => {
    const repository = new MemoryAnomalyRepository([
      rule({ id: "rule-1" }),
      rule({ id: "rule-2" }),
      rule({ id: "rule-other", organizationId: "organization-2" }),
    ]);
    const { service, getStanding } = createService(repository);

    await expect(service.evaluateAll({ now: NOW_INSTANT })).resolves.toMatchObject({
      alertsFired: 3,
    });
    expect(getStanding.mock.calls).toEqual([
      [{ organizationId: "organization-1", userId: null }],
      [{ organizationId: "organization-2", userId: null }],
    ]);
  });

  /** @scenario "Spend spike rules wait when their organization's standing cannot be read" */
  it("fires nothing for an organization whose standing cannot be read, and evaluates the next", async () => {
    const repository = new MemoryAnomalyRepository([
      rule({ id: "rule-unreadable", organizationId: "org-unreadable" }),
      rule({ id: "rule-standing", organizationId: "org-standing" }),
    ]);
    const { service, spend } = createService(
      repository,
      new FixedSpendReader(),
      (organizationId) => {
        if (organizationId === "org-unreadable") throw new Error("standing unreadable");
        return true;
      },
    );

    await expect(service.evaluateAll({ now: NOW_INSTANT })).resolves.toEqual({
      rulesEvaluated: 2,
      alertsFired: 1,
      skipped: {},
    });
    expect(spend.findSpendTotals).toHaveBeenCalledOnce();
    expect(repository.createAlert).toHaveBeenCalledWith(
      expect.objectContaining({ result: expect.objectContaining({ ruleId: "rule-standing" }) }),
    );
  });

  it("skips organizations without a governance tenant", async () => {
    const repository = new MemoryAnomalyRepository([rule()]);
    repository.tenantId = null;
    const { service, spend } = createService(repository);

    const summary = await service.evaluateAll({ now: NOW_INSTANT });

    expect(summary.skipped).toEqual({ skip_no_data: 1 });
    expect(spend.findSpendTotals).not.toHaveBeenCalled();
  });

  /** @scenario "Spend spike evaluation does not expose storage syntax" */
  it("passes a source scope as structured data rather than SQL", async () => {
    const repository = new MemoryAnomalyRepository([
      rule({ scope: "source", scopeId: "source-1" }),
    ]);
    const { service, spend } = createService(repository);

    await service.evaluateAll({ now: NOW_INSTANT });

    expect(spend.findSpendTotals).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceFilter: { type: "source", id: "source-1" },
      }),
    );
  });
});
