/**
 * Who a run reads gateway spend as, what it asks the gateway, and that a failed lookup refuses the
 * run rather than reading the spend unfiltered.
 * @see specs/lwql/gateway-personal-usage.feature
 */
import {
  LangWatchQLUnavailableError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangWatchQLPersonalUsageService } from "../langwatch-ql-personal-usage.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const SPEND = { tables: ["analytics.gateway_request_spend"] };
const ORGANIZATION_OF: Readonly<Record<string, string>> = {
  "project-a": "org-1",
  "project-b": "org-2",
};

type GatewayAsk = Parameters<GatewayApi["getHiddenPersonalUsage"]>[0];

/** The service over a gateway that hides `vk-<organization>` and records each ask. */
function serviceOver({
  gatewayOutage,
  projectsOutage,
  bound = true,
}: {
  gatewayOutage?: Error;
  projectsOutage?: Error;
  bound?: boolean;
} = {}) {
  const asked: GatewayAsk[] = [];
  const gateway = createApiFixture<GatewayApi>({
    getHiddenPersonalUsage: async (input) => {
      asked.push(input);
      if (gatewayOutage) throw gatewayOutage;
      return { virtualKeyIds: [`vk-${input.organizationId}`], budgetIds: [] };
    },
  });
  const projects = createApiFixture<ProjectApi>({
    findOrganizationIds: async ({ projectIds }) => {
      if (projectsOutage) throw projectsOutage;
      return projectIds.flatMap((id) => {
        const organizationId = ORGANIZATION_OF[id];
        return organizationId ? [{ id, organizationId }] : [];
      });
    },
  });
  const service = LangWatchQLPersonalUsageService.create(
    bound ? { gateway, projects } : { gateway: null, projects: null },
  );
  return { service, asked };
}

type Reader = NonNullable<LangWatchQLProtections["reader"]>;

/** The filters the run gets, asked for `projectIds` as `reader`; `"no one"` names none. */
function filtersFor({
  service,
  projectIds = ["project-a"],
  reader = { kind: "member", userId: "usr-ana" },
  validation = SPEND,
}: {
  service: LangWatchQLPersonalUsageService;
  projectIds?: string[];
  reader?: Reader | "no one";
  validation?: { tables: string[] };
}) {
  return service.filtersFor({
    database: "analytics",
    validation,
    projectIds,
    protections: {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      ...(reader === "no one" ? {} : { reader }),
    },
  });
}

describe("LangWatchQLPersonalUsageService", () => {
  describe("given a statement reading no gateway spend dataset", () => {
    /** @scenario "A run reading no gateway spend dataset asks nothing" */
    it("filters nothing and asks no one, even with nothing bound", async () => {
      const { service, asked } = serviceOver({ bound: false });

      const filters = await filtersFor({ service, validation: { tables: ["analytics.traces"] } });

      expect(filters.size).toBe(0);
      expect(asked).toEqual([]);
    });
  });

  describe("given a statement reading gateway spend", () => {
    /** @scenario "A run reads gateway spend as its member, its API key, or no one" */
    it("asks as the member who runs it", async () => {
      const { service, asked } = serviceOver();

      await filtersFor({ service });

      expect(asked).toEqual([
        { organizationId: "org-1", reader: { kind: "member", userId: "usr-ana" } },
      ]);
    });

    /** @scenario "A run reads gateway spend as its member, its API key, or no one" */
    it("asks as the API key, acting for its user", async () => {
      const { service, asked } = serviceOver();

      await filtersFor({ service, reader: { kind: "apiKey", apiKeyId: "key-1", userId: null } });

      expect(asked.map(({ reader }) => reader)).toEqual([
        { kind: "apiKey", apiKeyId: "key-1", userId: null },
      ]);
    });

    /** @scenario "A run reads gateway spend as its member, its API key, or no one" */
    it("asks as a project key, which is no one, when the run names no reader", async () => {
      const { service, asked } = serviceOver();

      await filtersFor({ service, reader: "no one" });

      expect(asked.map(({ reader }) => reader)).toEqual([{ kind: "projectKey" }]);
    });

    /** @scenario "Each gateway spend dataset leaves out the hidden keys or budgets it names" */
    it("leaves out what each organization of the run's projects hides", async () => {
      const { service, asked } = serviceOver();

      const filters = await filtersFor({ service, projectIds: ["project-a", "project-b"] });

      expect(asked.map(({ organizationId }) => organizationId)).toEqual(["org-1", "org-2"]);
      expect(filters.get("analytics.gateway_request_spend")).toBe(
        "VirtualKeyId NOT IN ('vk-org-1', 'vk-org-2')",
      );
    });
  });

  describe("given the lookup cannot be answered", () => {
    /** @scenario "A failed lookup of whose keys are personal refuses the run" */
    it.each([
      ["the gateway fails", { gatewayOutage: new Error("gateway unreachable") }],
      ["the project read fails", { projectsOutage: new Error("projects unreachable") }],
      ["nothing is bound to ask", { bound: false }],
    ])("refuses the run as retryable unavailable when %s", async (_case, setup) => {
      const { service } = serviceOver(setup);

      const refusal = filtersFor({ service });

      await expect(refusal).rejects.toBeInstanceOf(LangWatchQLUnavailableError);
      await expect(refusal).rejects.toMatchObject({ code: "lwql_unavailable", retryable: true });
    });

    /** @scenario "A failed lookup of whose keys are personal refuses the run" */
    it("refuses the run when a project's organization is not found", async () => {
      const { service, asked } = serviceOver();

      await expect(
        filtersFor({ service, projectIds: ["project-a", "project-gone"] }),
      ).rejects.toBeInstanceOf(LangWatchQLUnavailableError);
      expect(asked).toEqual([]);
    });
  });
});
