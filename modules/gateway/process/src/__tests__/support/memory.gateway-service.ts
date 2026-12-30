import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import type { GatewayRepositories } from "../../repositories/gateway.repositories.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import type { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayCacheRuleService } from "../../services/gateway-cache-rule.service.ts";
import { GatewayGuardrailService } from "../../services/gateway-guardrail.service.ts";
import { GatewayService, type GatewayBudgetOrganizations } from "../../services/gateway.service.ts";
import { guardrailEvaluatorsWith } from "./guardrail-evaluators.fixture.ts";

/**
 * Gateway's budget service over the memory registry, composed as gateway.app.ts composes it.
 * The repositories come back too, so a test seeds the ledger through the twin the service reads.
 */
export function memoryGatewayService({
  store,
  projects,
  organizations = createApiFixture<OrganizationApi>({ listGroupIdsForMember: async () => [] }),
}: {
  store: MemoryGatewayStore;
  projects: ProjectApi;
  organizations?: GatewayBudgetOrganizations;
}): { service: GatewayService; repositories: GatewayRepositories } {
  const { repositories } = new MemoryGatewayRepositories(store);
  const service = GatewayService.create({
    repository: repositories.budgets,
    projects,
    organizations,
    cacheRules: GatewayCacheRuleService.create(repositories.cacheRules),
    guardrails: GatewayGuardrailService.create({
      repository: repositories.guardrails,
      transactions: repositories.transactions,
      evaluators: createApiFixture<EvaluatorApi>({}),
      guardrailEvaluators: guardrailEvaluatorsWith(),
      monitors: createApiFixture<MonitorApi>({}),
      privacy: createApiFixture<DataPrivacyApi>({}),
      projects,
      audit: repositories.audit,
      virtualKeys: repositories.virtualKeys,
      changes: repositories.changeEvents,
    }),
  });
  return { service, repositories };
}
