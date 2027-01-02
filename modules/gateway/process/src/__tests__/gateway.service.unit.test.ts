import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  GatewayBudgetCheckResult,
  GatewayGuardrailBundleEntry,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { GatewayAuditRepository } from "../repositories/gateway-audit.repository.ts";
import {
  GatewayBudgetRepository,
  type GatewayBudgetCheckReadInput,
} from "../repositories/gateway-budget.repository.ts";
import { GatewayCacheRuleRepository } from "../repositories/gateway-cache-rule.repository.ts";
import { GatewayGuardrailRepository } from "../repositories/gateway-guardrail.repository.ts";
import { GatewayCacheRuleService } from "../services/gateway-cache-rule.service.ts";
import { GatewayGuardrailService } from "../services/gateway-guardrail.service.ts";
import { GatewayService } from "../services/gateway.service.ts";
import { guardrailEvaluatorsWith } from "./support/guardrail-evaluators.fixture.ts";

class FakeBudgetRepository extends GatewayBudgetRepository {
  input: GatewayBudgetCheckReadInput | null = null;

  constructor(private readonly result: GatewayBudgetCheckResult) {
    super();
  }

  findAttributedUserTemplates(): Promise<never[]> {
    return Promise.resolve([]);
  }

  findBucketBoundaries(): Promise<never[]> {
    return Promise.resolve([]);
  }

  check(input: GatewayBudgetCheckReadInput): Promise<GatewayBudgetCheckResult> {
    this.input = input;
    return Promise.resolve(this.result);
  }

  findAll(): never {
    throw new Error("not used");
  }
  findForProject(): never {
    throw new Error("not used");
  }
  findWithHealth(): never {
    throw new Error("not used");
  }
  findPageWithHealth(): never {
    throw new Error("not used");
  }
  findForProjectWithHealth(): never {
    throw new Error("not used");
  }
  findById(): never {
    throw new Error("not used");
  }
  findHealthById(): never {
    throw new Error("not used");
  }
  findDetailById(): never {
    throw new Error("not used");
  }
  findScopeReachCandidates(): never {
    throw new Error("not used");
  }
  assertScopeWithinOrganization(): never {
    throw new Error("not used");
  }
  create(): never {
    throw new Error("not used");
  }
  update(): never {
    throw new Error("not used");
  }
  archive(): never {
    throw new Error("not used");
  }
  reset(): never {
    throw new Error("not used");
  }
  resolveApplicableBudgets(): never {
    throw new Error("not used");
  }
  resolveScopeTargets(): never {
    throw new Error("not used");
  }
  findVirtualKeyProjectScopes(): never {
    throw new Error("not used");
  }
}

class EmptyCacheRuleRepository extends GatewayCacheRuleRepository {
  findAll(): never {
    throw new Error("not used");
  }
  findPage(): never {
    throw new Error("not used");
  }
  findById(): never {
    throw new Error("not used");
  }
  create(): never {
    throw new Error("not used");
  }
  update(): never {
    throw new Error("not used");
  }
  archive(): never {
    throw new Error("not used");
  }
  findEnabledForOrganization(): never {
    throw new Error("not used");
  }
}

class EmptyGuardrailRepository extends GatewayGuardrailRepository {
  findAttached(): never {
    throw new Error("not used");
  }
  findAll(): never {
    throw new Error("not used");
  }
  findBundleEntries(): never {
    throw new Error("not used");
  }
  findById(): never {
    throw new Error("not used");
  }
  create(): never {
    throw new Error("not used");
  }
  update(): never {
    throw new Error("not used");
  }
  archive(): never {
    throw new Error("not used");
  }
  findRunnableForCheck(): never {
    throw new Error("not used");
  }
}

/** Every monitor read refuses: this suite exercises the budget half only. */
function unusedMonitors(): MonitorApi {
  const refuse = (): never => {
    throw new Error("not used");
  };

  return new Proxy({}, { get: () => refuse, has: () => true }) as MonitorApi;
}

class NullGatewayAudit implements GatewayAuditRepository {
  append(): Promise<void> {
    return Promise.resolve();
  }
}

function serviceFor(result: GatewayBudgetCheckResult): {
  service: GatewayService;
  repository: FakeBudgetRepository;
} {
  const repository = new FakeBudgetRepository(result);
  const projects = createApiFixture<ProjectApi>({ listIdsByOrganization: async () => [] });
  return {
    service: GatewayService.create({
      repository,
      projects,
      organizations: createApiFixture<OrganizationApi>(),
      cacheRules: GatewayCacheRuleService.create(new EmptyCacheRuleRepository()),
      guardrails: GatewayGuardrailService.create({
        repository: new EmptyGuardrailRepository(),
        transactions: { run: (work) => work({}) },
        evaluators: createApiFixture<EvaluatorApi>(),
        guardrailEvaluators: guardrailEvaluatorsWith(),
        monitors: unusedMonitors(),
        privacy: createApiFixture<DataPrivacyApi>(),
        projects,
        audit: new NullGatewayAudit(),
        virtualKeys: { findUnrevokedInOrganization: async () => [] },
        changes: { append: async () => ({ revision: 0n }) },
      }),
    }),
    repository,
  };
}

/** A service whose cache-rule and guardrail catalogues actually answer. */
function serviceOverCatalogues({
  cacheRules,
  guardrails,
}: {
  cacheRules: unknown[];
  guardrails: Pick<GatewayGuardrailBundleEntry, "id" | "direction">[];
}): GatewayService {
  const projects = createApiFixture<ProjectApi>({ listIdsByOrganization: async () => [] });
  const cacheRuleRepository = new EmptyCacheRuleRepository();
  const guardrailRepository = new EmptyGuardrailRepository();
  cacheRuleRepository.findEnabledForOrganization = (async () => cacheRules) as never;
  guardrailRepository.findBundleEntries = (async () => guardrails) as never;

  return GatewayService.create({
    repository: new FakeBudgetRepository({
      decision: "allow",
      warnings: [],
      blockReason: null,
      blockedBy: [],
      scopes: [],
    }),
    projects,
    organizations: createApiFixture<OrganizationApi>(),
    cacheRules: GatewayCacheRuleService.create(cacheRuleRepository),
    guardrails: GatewayGuardrailService.create({
      repository: guardrailRepository,
      transactions: { run: (work) => work({}) },
      evaluators: createApiFixture<EvaluatorApi>(),
      guardrailEvaluators: guardrailEvaluatorsWith(),
      monitors: unusedMonitors(),
      privacy: createApiFixture<DataPrivacyApi>(),
      projects,
      audit: new NullGatewayAudit(),
      virtualKeys: { findUnrevokedInOrganization: async () => [] },
      changes: { append: async () => ({ revision: 0n }) },
    }),
  });
}

describe("GatewayService configuration bundle", () => {
  describe("given an organization with enabled rules and a virtual key on a trace project", () => {
    describe("when the Gateway materialises its configuration bundle", () => {
      /** @scenario "A configuration bundle includes only eligible persistence records" */
      it("takes the enabled rules the catalogue answers with and drops attachments the project has not got", async () => {
        const service = serviceOverCatalogues({
          cacheRules: [{ id: "rule_enabled" }],
          guardrails: [{ id: "guardrail_present", direction: "pre" }],
        });

        const bundle = await service.loadConfigurationPersistence({
          organizationId: "org_1",
          traceProjectId: "project_1",
          guardrailAttachments: [
            { direction: "pre", guardrailIds: ["guardrail_present", "guardrail_absent"] },
            { direction: "post", guardrailIds: ["guardrail_absent"] },
          ],
        });

        expect(bundle.cacheRules).toEqual([{ id: "rule_enabled" }]);
        expect(bundle.guardrails).toEqual([{ id: "guardrail_present", direction: "pre" }]);
        // The output attachment named only a guardrail this project's
        // catalogue does not hold, so it leaves the bundle entirely rather
        // than travelling as an empty direction the gateway would enforce.
        expect(bundle.attachments).toEqual([
          { direction: "pre", guardrailIds: ["guardrail_present"] },
        ]);
      });

      /** @scenario "A configuration bundle includes only eligible persistence records" */
      it("asks no project catalogue and attaches no guardrail when the key targets no trace project", async () => {
        const service = serviceOverCatalogues({
          cacheRules: [{ id: "rule_enabled" }],
          guardrails: [{ id: "guardrail_present", direction: "pre" }],
        });

        const bundle = await service.loadConfigurationPersistence({
          organizationId: "org_1",
          traceProjectId: null,
          guardrailAttachments: [{ direction: "pre", guardrailIds: ["guardrail_present"] }],
        });

        expect(bundle.cacheRules).toEqual([{ id: "rule_enabled" }]);
        expect(bundle.guardrails).toEqual([]);
        expect(bundle.attachments).toEqual([]);
      });
    });
  });
});

describe("GatewayService budget decisions", () => {
  it("forwards the canonical budget check with Project-owned tenant ids", async () => {
    const { service, repository } = serviceFor({
      decision: "hard_block",
      warnings: [],
      blockReason: "Budget exceeded for scope=organization window=month",
      blockedBy: [],
      scopes: [],
    });

    await expect(
      service.checkBudget({
        organizationId: "org_1",
        teamId: null,
        projectId: null,
        virtualKeyId: "vk_1",
        projectedCostUsd: "0.50",
      }),
    ).resolves.toMatchObject({ decision: "hard_block" });

    expect(repository.input).toMatchObject({ organizationId: "org_1", tenantIds: [] });
  });

  it("does not rewrite provider-filtered budget decisions from the repository", async () => {
    const { service } = serviceFor({
      decision: "soft_warn",
      warnings: [{ scope: "organization", pctUsed: 90, limitUsd: "1" }],
      blockReason: null,
      blockedBy: [],
      scopes: [
        {
          scope: "organization",
          scopeId: "org_1",
          window: "month",
          spentUsd: "0.9",
          limitUsd: "1",
        },
      ],
    });

    await expect(
      service.checkBudget({
        organizationId: "org_1",
        teamId: null,
        projectId: null,
        virtualKeyId: "vk_1",
        projectedCostUsd: "0.01",
        providerKey: "provider_anthropic",
      }),
    ).resolves.toMatchObject({ decision: "soft_warn", blockedBy: [] });
  });
});
