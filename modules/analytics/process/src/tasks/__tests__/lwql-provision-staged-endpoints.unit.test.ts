/**
 * A staged server is provisioned before cut-over, beside the live private routes.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { lwqlProvisioningEndpointsOf } from "../lwql-provision-plan.task.ts";

describe("given a live private route and a staged one", () => {
  describe("when LangWatchQL provisioning lists its private targets", () => {
    /** @scenario "LangWatchQL provisioning reaches a staged server" */
    it("lists both servers", () => {
      const endpoints = lwqlProvisioningEndpointsOf({
        source: {
          CLICKHOUSE_URL: "http://shared:8123/langwatch",
          CLICKHOUSE_URL__beta__org_2: "http://private:8123/langwatch",
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://managed:8443/langwatch",
        },
      });

      expect(endpoints).toEqual([
        { organizationId: "org_2", url: "http://private:8123/langwatch" },
        { organizationId: "org_1", url: "https://managed:8443/langwatch" },
      ]);
    });
  });

  describe("when two staged variables name one organization", () => {
    /** @scenario "A broken staged route never blocks live maintenance" */
    it("still lists the live private route", () => {
      const endpoints = lwqlProvisioningEndpointsOf({
        source: {
          CLICKHOUSE_URL: "http://shared:8123/langwatch",
          CLICKHOUSE_URL__beta__org_2: "http://private:8123/langwatch",
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://managed:8443/langwatch",
          CLICKHOUSE_STAGED_URL__other__org_1: "https://managed-2:8443/langwatch",
        },
      });

      expect(endpoints).toEqual([
        { organizationId: "org_2", url: "http://private:8123/langwatch" },
      ]);
    });
  });
});
