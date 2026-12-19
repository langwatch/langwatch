/**
 * The fence a scenario run dials an HTTP target through, composed as the runner composes it:
 * scenario's config resolves the deployment's egress leaves and states them on the child's
 * environment, and the child decodes them into its URL validator.
 * @see specs/features/scenarios/on-prem-hostname-validation.feature
 */
import dns from "node:dns/promises";

import { parseProcessConfig } from "@langwatch/config";
import { createSsrfUrlValidator } from "@langwatch/egress";
import {
  decodeScenarioEgressPolicy,
  encodeScenarioEgressPolicy,
  scenarioConfig,
} from "@langwatch/scenario-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveChildTlsEnv } from "../rules/child-tls-env.rules.ts";

/** The parent's two lines, then the child's one, for a given environment. */
function runnerUrlValidator(source: Record<string, string>) {
  const { scenario } = parseProcessConfig({
    owners: [{ name: "scenario", config: scenarioConfig }],
    environment: source,
  });
  const encoded = encodeScenarioEgressPolicy({
    blockLocal: scenario.blockLocalHttpCalls,
    allowedHosts: [...scenario.allowedProxyHosts],
  });
  return createSsrfUrlValidator(decodeScenarioEgressPolicy(encoded));
}

/** The child's own `rejectUnauthorized`, read off the environment the parent stated. */
function runnerRejectsUnauthorized(isSaaS: boolean): boolean {
  const childEnv = resolveChildTlsEnv({
    isSaaS,
    nodeEnv: "development",
    nodeExtraCaCerts: undefined,
  });
  return childEnv.NODE_TLS_REJECT_UNAUTHORIZED !== "0";
}

function resolvesTo(records: { a?: string[]; aaaa?: string[] }) {
  vi.spyOn(dns, "resolve").mockImplementation(async (_hostname: string, recordType?: string) =>
    recordType === "A" ? (records.a ?? []) : (records.aaaa ?? []),
  );
}

afterEach(() => vi.restoreAllMocks());

describe("the scenario runner's outbound fence", () => {
  describe("given BLOCK_LOCAL_HTTP_CALLS is unset", () => {
    describe("when the runner validates a private destination", () => {
      /** @scenario "Scenario runner reaches a private hostname when BLOCK_LOCAL_HTTP_CALLS is unset" */
      it("admits a hostname that resolves into a private range", async () => {
        resolvesTo({ a: ["10.0.0.5"] });

        await expect(
          runnerUrlValidator({})("https://agent.internal.example.test/chat"),
        ).resolves.toMatchObject({ type: "resolved", resolvedIp: "10.0.0.5" });
      });

      /** @scenario "Private IP literals are allowed when BLOCK_LOCAL_HTTP_CALLS is unset" */
      it("admits a private IP literal", async () => {
        await expect(runnerUrlValidator({})("http://10.0.0.5:8080/chat")).resolves.toMatchObject({
          type: "resolved",
          resolvedIp: "10.0.0.5",
          port: 8080,
        });
      });
    });
  });

  describe('given BLOCK_LOCAL_HTTP_CALLS is "true"', () => {
    const blocking = { BLOCK_LOCAL_HTTP_CALLS: "true" };

    describe("when the runner validates a private destination", () => {
      /** @scenario 'Scenario runner blocks a private hostname when BLOCK_LOCAL_HTTP_CALLS is "true"' */
      it("refuses a hostname that resolves into a private range", async () => {
        resolvesTo({ a: ["10.0.0.5"] });

        await expect(
          runnerUrlValidator(blocking)("https://agent.internal.example.test/chat"),
        ).rejects.toMatchObject({ reason: "private_address" });
      });

      /** @scenario 'Private IP literals are blocked when BLOCK_LOCAL_HTTP_CALLS is "true"' */
      it("refuses a private IP literal", async () => {
        await expect(
          runnerUrlValidator(blocking)("http://10.0.0.5:8080/chat"),
        ).rejects.toMatchObject({ reason: "private_address" });
      });
    });
  });

  describe("given either setting of BLOCK_LOCAL_HTTP_CALLS", () => {
    const toggles: Record<string, string>[] = [
      {},
      { BLOCK_LOCAL_HTTP_CALLS: "true" },
      { BLOCK_LOCAL_HTTP_CALLS: "false" },
    ];

    describe("when the runner validates a cloud metadata endpoint", () => {
      /** @scenario "Cloud metadata endpoints are blocked even when BLOCK_LOCAL_HTTP_CALLS is <toggle>" */
      it("refuses it whatever the local-address policy says", async () => {
        for (const source of toggles) {
          await expect(
            runnerUrlValidator(source)("http://169.254.169.254/latest/meta-data/"),
          ).rejects.toMatchObject({ reason: "metadata_endpoint" });
        }
      });
    });

    describe("when the runner validates a cloud provider internal domain", () => {
      /** @scenario "Cloud provider internal domains are blocked even when BLOCK_LOCAL_HTTP_CALLS is <toggle>" */
      it("refuses it whatever the local-address policy says", async () => {
        for (const source of toggles) {
          await expect(
            runnerUrlValidator(source)("https://s3.amazonaws.com/chat"),
          ).rejects.toMatchObject({ reason: "cloud_internal_domain" });
        }
      });
    });
  });

  describe("given IS_SAAS is set beside the local-address policy", () => {
    describe("when IS_SAAS is true and BLOCK_LOCAL_HTTP_CALLS is unset", () => {
      /** @scenario "TS validator ignores IS_SAAS for SSRF blocking" */
      it("admits a private IP literal", async () => {
        await expect(
          runnerUrlValidator({ IS_SAAS: "true" })("http://10.0.5.3/"),
        ).resolves.toMatchObject({
          type: "resolved",
          resolvedIp: "10.0.5.3",
        });
      });
    });

    describe("when IS_SAAS is false and BLOCK_LOCAL_HTTP_CALLS is true", () => {
      /** @scenario "TS validator with explicit BLOCK_LOCAL_HTTP_CALLS overrides any IS_SAAS state" */
      it("refuses a private IP literal", async () => {
        await expect(
          runnerUrlValidator({ IS_SAAS: "false", BLOCK_LOCAL_HTTP_CALLS: "true" })(
            "http://10.0.5.3/",
          ),
        ).rejects.toMatchObject({ reason: "private_address" });
      });
    });
  });

  describe("given the deployment is not SaaS", () => {
    describe("when the runner builds a fetch request", () => {
      /** @scenario "Scenario runner allows self-signed certificates when IS_SAAS is false" */
      it("dials with certificate verification off", () => {
        expect(runnerRejectsUnauthorized(false)).toBe(false);
      });
    });
  });

  describe("given the deployment is SaaS", () => {
    describe("when the runner builds a fetch request", () => {
      /** @scenario "Scenario runner enforces TLS certificates when IS_SAAS is true" */
      it("dials with certificate verification on", () => {
        expect(runnerRejectsUnauthorized(true)).toBe(true);
      });
    });
  });
});
