/**
 * The Playground's request limit as the module wires it: the configured `modelsOrgRpm`, counted
 * per organisation on the module's own repository, before the models door (ADR-276 decision 8).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import { MODEL_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { LANGWATCH_PII_MODEL_ID } from "@langwatch/model-provider-contract";
import { ResourceScope } from "@langwatch/process";
import {
  type ProjectApi,
  type ProjectWithTeam,
  projectWithTeamSchema,
} from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { spendAttributionOf } from "../../rules/gateway-spend-attribution.rules.ts";
import { LANGWATCH_MODELS_RELEASE_FLAG } from "../../services/langwatch-models-door-key.service.ts";
import { GatewayModule } from "../gateway.app.ts";

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "project_1";
const TEAM_ID = "team_1";
const CREATED = new Date("2026-12-01T00:00:00.000Z");
const PEPPER = "0123456789abcdef0123456789abcdef";

function peer(name: string): never {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property === "symbol") return undefined;
        throw new Error(`The ${name} peer was called for "${String(property)}".`);
      },
    },
  ) as never;
}

function projectWithTeam(): ProjectWithTeam {
  return projectWithTeamSchema.parse({
    id: PROJECT_ID,
    name: "Project",
    slug: "project",
    apiKey: "api-key",
    lwqlKey: "lwql-key",
    teamId: TEAM_ID,
    language: "typescript",
    framework: "none",
    kind: "application",
    firstMessage: false,
    integrated: true,
    createdAt: CREATED,
    updatedAt: CREATED,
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
    team: {
      id: TEAM_ID,
      name: "Team",
      slug: "team",
      organizationId: ORGANIZATION_ID,
      createdAt: CREATED,
      updatedAt: CREATED,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  });
}

async function gatewayApp({ modelsOrgRpm }: { modelsOrgRpm: number }): Promise<GatewayModule> {
  const flags = new Set<string>([LANGWATCH_MODELS_RELEASE_FLAG, MODEL_CREDITS_FLAG]);
  return GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: peer("authz"),
      projects: createApiFixture<ProjectApi>({ findWithTeam: async () => projectWithTeam() }),
      evaluators: peer("evaluators"),
      evaluations: peer("evaluations"),
      monitors: peer("monitors"),
      organizations: peer("organizations"),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (flag) => flags.has(flag),
      }),
      modelProviders: peer("modelProviders"),
      traces: peer("traces"),
      oneTimeReveals: peer("oneTimeReveals"),
      apiKeys: peer("apiKeys"),
      licensing: peer("licensing"),
      instantEvalJudge: peer("instantEvalJudge"),
      dataPrivacy: peer("dataPrivacy"),
      billing: peer("billing"),
      retention: peer("retention"),
    },
    repositories: MemoryGatewayRepositories.create(),
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: void 0,
      baseUrl: undefined,
      publicUrl: undefined,
      isSaas: true,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
      modelsOrgRpm,
    },
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (handle, build) =>
      build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? PEPPER : undefined),
    ),
  });
}

const PII_RUN = {
  projectId: PROJECT_ID,
  model: LANGWATCH_PII_MODEL_ID,
  mode: "pii" as const,
  text: "Ana",
};

describe("GatewayModule.runLangwatchModelsPlayground", () => {
  describe("given the configured LangWatch models limit is 1 request per minute", () => {
    /** @scenario "An organisation over its LangWatch models request limit is refused like an API call" */
    it("lets the first run reach the door and refuses the second rate_limited before it", async () => {
      // The door's first call is data-privacy's redactPii, a peer this test leaves unanswered.
      const app = await gatewayApp({ modelsOrgRpm: 1 });

      const first = await app
        .runLangwatchModelsPlayground(PII_RUN)
        .catch((error: unknown) => error);
      expect(first).toMatchObject({ message: expect.stringContaining("dataPrivacy peer") });
      await expect(app.runLangwatchModelsPlayground(PII_RUN)).rejects.toMatchObject({
        code: "rate_limited",
        httpStatus: 429,
      });
    });
  });

  describe("given the configured limit is 0", () => {
    it("lets every run reach the door", async () => {
      const app = await gatewayApp({ modelsOrgRpm: 0 });

      for (let run = 0; run < 3; run++) {
        const outcome = await app
          .runLangwatchModelsPlayground(PII_RUN)
          .catch((error: unknown) => error);
        expect(outcome).toMatchObject({ message: expect.stringContaining("dataPrivacy peer") });
      }
    });
  });
});

describe("spendAttributionOf", () => {
  it("debits a project's spend to its own team and that team's organisation", () => {
    expect(spendAttributionOf(projectWithTeam())).toEqual({
      organizationId: ORGANIZATION_ID,
      teamId: TEAM_ID,
    });
  });
});
