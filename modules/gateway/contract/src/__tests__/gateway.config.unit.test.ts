import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { gatewayConfig } from "../gateway.config.ts";

const read = (source: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "gateway", config: gatewayConfig }],
    environment: source,
  }).gateway;

describe("gateway server configuration", () => {
  describe("given a deployment sets nothing", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("reads every address and the grace absent, isSaas, loopback voice providers and the local block off, no allowed hosts, the fold cache at its default", () => {
      expect(read({})).toEqual({
        spendSettlementGraceMs: undefined,
        internalUrl: undefined,
        controlPlaneUrl: undefined,
        baseUrl: undefined,
        publicUrl: undefined,
        publicBaseUrl: undefined,
        isSaas: false,
        nodeEnvironment: void 0,
        allowLoopbackVoiceProviders: false,
        foldCacheTtlSeconds: 300,
        blockLocalHttpCalls: false,
        allowedProxyHosts: [],
        configSealingPublicKey: undefined,
        internalStrict: false,
        modelsOrgRpm: 600,
      });
    });
  });

  describe("given a deployment sets the LangWatch models request limit", () => {
    it("reads it as a number, and 0 as the limit turned off", () => {
      expect(read({ LW_GATEWAY_MODELS_ORG_RPM: "120" })).toMatchObject({ modelsOrgRpm: 120 });
      expect(read({ LW_GATEWAY_MODELS_ORG_RPM: "0" })).toMatchObject({ modelsOrgRpm: 0 });
    });
  });

  describe("given a deployment sets the sealing key and strict", () => {
    it("reads the public key and turns strict on", () => {
      expect(
        read({
          LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY: "a-public-key",
          LW_GATEWAY_INTERNAL_STRICT: "true",
        }),
      ).toMatchObject({ configSealingPublicKey: "a-public-key", internalStrict: true });
    });
  });

  describe("given a deployment refuses local calls and allows two hosts by name", () => {
    it("reads the address fence an A2A target URL is checked against", () => {
      expect(
        read({
          BLOCK_LOCAL_HTTP_CALLS: "true",
          ALLOWED_PROXY_HOSTS: "agents.acme.internal, mcp.acme.internal",
        }),
      ).toMatchObject({
        blockLocalHttpCalls: true,
        allowedProxyHosts: ["agents.acme.internal", "mcp.acme.internal"],
      });
    });
  });

  describe("given the settlement grace is set", () => {
    /** @scenario "One variable has one owner across every process" */
    it("carries it as written, so the REST policy and the sweeper agree", () => {
      expect(read({ LW_SPEND_SETTLEMENT_GRACE_MS: "90000" }).spendSettlementGraceMs).toBe("90000");
    });
  });
});
