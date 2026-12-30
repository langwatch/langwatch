import { ResourceScope } from "@langwatch/process";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

/**
 * @vitest-environment node
 * Spec: specs/security/ssrf-blocking.feature,
 * "A hosted deployment refuses to start without the fence".
 */
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayModule } from "../gateway.app.ts";

const noSecrets = new ScopedSecrets(async (_handle, build) => build(undefined));

function boot({
  isSaas,
  blockLocalHttpCalls,
  nodeEnvironment = "production",
  allowedProxyHosts = [],
}: {
  isSaas: boolean;
  blockLocalHttpCalls: boolean;
  allowedProxyHosts?: string[];
  nodeEnvironment?: string;
}) {
  return GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture({}),
      projects: createApiFixture({}),
      evaluators: createApiFixture({}),
      evaluations: createApiFixture({}),
      monitors: createApiFixture({}),
      organizations: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture({}),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture({}),
      licensing: createApiFixture({}),
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
      billing: createApiFixture({}),
      retention: createApiFixture({}),
    },
    repositories: MemoryGatewayRepositories.create(),
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: "https://app.acme.example",
      baseUrl: void 0,
      publicUrl: void 0,
      isSaas,
      nodeEnvironment,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls,
      allowedProxyHosts,
      configSealingPublicKey: undefined,
      internalStrict: false,
      modelsOrgRpm: 0,
    },
    resources: new ResourceScope(),
    secrets: noSecrets,
  });
}

describe("GatewayModule boot on a hosted production deployment", () => {
  describe("given BLOCK_LOCAL_HTTP_CALLS is unset or false", () => {
    /** @scenario "The control plane refuses to start on a hosted deployment without BLOCK_LOCAL_HTTP_CALLS" */
    it("refuses, naming the variable", async () => {
      await expect(boot({ isSaas: true, blockLocalHttpCalls: false })).rejects.toMatchObject({
        name: "GatewayEgressConfigurationError",
        env: "BLOCK_LOCAL_HTTP_CALLS",
        message: expect.stringContaining("BLOCK_LOCAL_HTTP_CALLS=true"),
      });
    });
  });

  describe("given a development process with BLOCK_LOCAL_HTTP_CALLS unset", () => {
    /** @scenario "The control plane refuses to start on a hosted deployment without BLOCK_LOCAL_HTTP_CALLS" */
    it("starts, so a local stack in the hosted mode can reach its own stand-ins", async () => {
      await expect(
        boot({ isSaas: true, blockLocalHttpCalls: false, nodeEnvironment: "development" }),
      ).resolves.toBeInstanceOf(GatewayModule);
    });
  });

  describe("given BLOCK_LOCAL_HTTP_CALLS is true", () => {
    it("starts", async () => {
      await expect(boot({ isSaas: true, blockLocalHttpCalls: true })).resolves.toBeInstanceOf(
        GatewayModule,
      );
    });
  });
});

describe("GatewayModule boot with an .internal host in ALLOWED_PROXY_HOSTS", () => {
  /** @scenario "The control plane refuses to start on a hosted deployment that allowlists an .internal host" */
  it.each(["llm.corp.internal", " LLM.Corp.Internal. "])(
    "refuses %s on a hosted deployment, naming the variable",
    async (host) => {
      await expect(
        boot({ isSaas: true, blockLocalHttpCalls: true, allowedProxyHosts: ["10.0.5.3", host] }),
      ).rejects.toMatchObject({
        name: "GatewayEgressConfigurationError",
        env: "ALLOWED_PROXY_HOSTS",
      });
    },
  );

  /** @scenario "The control plane refuses to start on a hosted deployment that allowlists an .internal host" */
  it("starts on a self-hosted deployment, and on a hosted one that names another host", async () => {
    const internal = { blockLocalHttpCalls: true, allowedProxyHosts: ["llm.corp.internal"] };
    const other = { blockLocalHttpCalls: true, allowedProxyHosts: ["llm.internal.example.com"] };

    await expect(boot({ isSaas: false, ...internal })).resolves.toBeInstanceOf(GatewayModule);
    await expect(boot({ isSaas: true, ...other })).resolves.toBeInstanceOf(GatewayModule);
  });
});

describe("GatewayModule boot on a self-hosted deployment", () => {
  describe("given BLOCK_LOCAL_HTTP_CALLS is unset", () => {
    /** @scenario "The control plane starts on a self-hosted deployment with BLOCK_LOCAL_HTTP_CALLS unset" */
    it("starts with today's permissive default", async () => {
      await expect(boot({ isSaas: false, blockLocalHttpCalls: false })).resolves.toBeInstanceOf(
        GatewayModule,
      );
    });
  });
});
