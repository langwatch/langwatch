/**
 * A judge call is priced at the project's own stored cost rule ahead of the catalogue, read
 * from real Postgres through the same costs service the settings page writes with.
 * @vitest-environment node
 * @see modules/model-provider/specs/model-provider-judge-structured.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { MockLanguageModelV3 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ModelProviderCostsService } from "../features/model-cost/services/model-provider-costs.service.ts";
import { PrismaModelCostRepository } from "../repositories/prisma/prisma.model-cost.repository.ts";
import { AiCallFailureService } from "../services/ai-call-failure.service.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderExecutionHandleService } from "../services/model-provider-execution-handle.service.ts";
import { ModelProviderJudgeStructuredService } from "../services/model-provider-judge-structured.service.ts";
import { ModelProviderScopeService } from "../services/model-provider-scope.service.ts";
import {
  DB_URL,
  cleanupTenancyFixture,
  createPrismaProjects,
  createTenancyFixture,
  createTestAuthzApi,
  createTestPrismaClient,
  idService,
  TestModelProviderCatalog,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

const JUDGE_MODEL = "openai/gpt-6-luna";
const RULE_INPUT_RATE = 0.00001;
const RULE_OUTPUT_RATE = 0.00002;

describe.skipIf(!DB_URL)("judge call pricing with a stored cost rule (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const scopes = ModelProviderScopeService.create({
    projects: createPrismaProjects(prisma),
    organizations: {
      getBillingProfile: async (input: { organizationId: string }) => ({
        id: input.organizationId,
      }),
      getTeamById: async (input: { teamId: string }) => {
        const team = await prisma.team.findUniqueOrThrow({ where: { id: input.teamId } });
        return { id: team.id, organizationId: team.organizationId };
      },
    } as never,
  });
  const namespace = testNamespace("judge-cost");
  let tenant: TenancyFixture;
  let costs: ModelProviderCostsService;

  beforeAll(async () => {
    tenant = await createTenancyFixture(prisma, namespace);
    costs = ModelProviderCostsService.create({
      costs: PrismaModelCostRepository.create(prisma),
      catalog: new TestModelProviderCatalog(),
      authorization: ModelProviderAuthorizationService.create(
        createTestAuthzApi(async () => ({ permitted: true, organizationRole: null })),
      ),
      ids: idService,
      scopes,
    });
  });

  afterAll(async () => {
    await prisma.customLLMModelCost.deleteMany({
      where: { organizationId: tenant.organizationId },
    });
    await cleanupTenancyFixture(prisma, tenant);
    await prisma.$disconnect();
  });

  /** @scenario "A project's own cost rule prices the judge call ahead of the catalogue" */
  it("prices the verdict at the project's rule, not the catalogue's", async () => {
    await costs.upsert({
      projectId: tenant.projectId,
      scopeType: "PROJECT",
      scopeId: tenant.projectId,
      model: JUDGE_MODEL,
      regex: "^openai\\/gpt-6-luna$",
      inputCostPerToken: RULE_INPUT_RATE,
      outputCostPerToken: RULE_OUTPUT_RATE,
      actorId: tenant.adminUserId,
    });
    const execution = ModelProviderExecutionHandleService.create({
      modelProviders: createApiFixture<ModelProviderApi>(),
      projects: createApiFixture<ProjectApi>(),
      executionProxyBaseUrl: "https://nlp.example.test/go/proxy/v1",
    });
    vi.spyOn(execution, "resolveWithModel").mockImplementation(async (input) => ({
      handle: new MockLanguageModelV3({
        doGenerate: async () => ({
          content: [
            {
              type: "tool-call",
              toolCallId: "call_1",
              toolName: "submit_verdict",
              input: JSON.stringify({ verdict: true }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: {
            inputTokens: { total: 1_000, noCache: 1_000, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 50, text: 50, reasoning: 0 },
          },
          warnings: [],
        }),
      }),
      model: JUDGE_MODEL,
      dialect: "chat",
      projectRates: input.projectRates ?? [],
    }));
    const service = ModelProviderJudgeStructuredService.create({
      execution,
      aiCallFailures: AiCallFailureService.create(),
      costRules: { listCosts: (input) => costs.list(input) },
      logger: createTestLogger().logger,
    });

    const answer = await service.judge({
      projectId: tenant.projectId,
      featureKey: "evaluator.create_default",
      system: "You judge agent answers.",
      messages: [{ role: "user", content: [{ type: "text", text: "Was it polite?" }] }],
      schema: z.object({ verdict: z.boolean() }),
      timeoutMs: 10_000,
    });

    expect(answer.object).toEqual({ verdict: true });
    expect(answer.costUsd).toBeCloseTo(1_000 * RULE_INPUT_RATE + 50 * RULE_OUTPUT_RATE, 12);
  });
});
