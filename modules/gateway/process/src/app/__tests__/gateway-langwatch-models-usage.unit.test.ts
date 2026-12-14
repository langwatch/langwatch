/**
 * @vitest-environment node
 * `GatewayModule.langwatchModelsUsage`: a deployment with no ledger answers unavailable.
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { ResourceScope } from "@langwatch/process";
import { ScopedSecrets } from "@langwatch/secrets";
import { describe, expect, it } from "vitest";

import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayModule } from "../gateway.app.ts";

/** A peer that answers nothing: the composition resolves it, no test call reaches it. */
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

async function appOver(repositories: ReturnType<typeof MemoryGatewayRepositories.create>) {
  return GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: peer("authz"),
      projects: peer("projects"),
      evaluators: peer("evaluators"),
      evaluations: peer("evaluations"),
      monitors: peer("monitors"),
      organizations: peer("organizations"),
      featureFlags: peer("featureFlags"),
      modelProviders: peer("modelProviders"),
      traces: peer("traces"),
      oneTimeReveals: peer("oneTimeReveals"),
      apiKeys: peer("apiKeys"),
      licensing: peer("licensing"),
      instantEvalJudge: peer("instantEvalJudge"),
      dataPrivacy: peer("dataPrivacy"),
    },
    repositories,
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: void 0,
      baseUrl: undefined,
      publicUrl: undefined,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
    },
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });
}

describe("GatewayModule.langwatchModelsUsage", () => {
  describe("given a deployment whose tier holds no spend ledger", () => {
    /** @scenario A deployment without a ledger says so */
    it("answers unavailable, with no figure that could read as zero", async () => {
      const repositories = {
        ...MemoryGatewayRepositories.create(),
        langwatchModelsSpend: undefined as never,
      };
      const app = await appOver(repositories);

      const usage = await app.langwatchModelsUsage({
        organizationId: "org_1",
        userId: "user_1",
        fromDay: "2026-09-14",
        toDay: "2026-09-20",
      });

      expect(usage).toEqual({ outcome: "unavailable" });
    });
  });
});
