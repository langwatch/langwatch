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

import { strictestLangWatchQLProtections } from "../../rules/langwatch-ql-query-scope.rules.ts";
import { LangWatchQLPersonalUsageService } from "../langwatch-ql-personal-usage.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const SPEND = { tables: ["analytics.gateway_request_spend"] };
const ORGANIZATION_OF: Readonly<Record<string, string>> = {
  "project-a": "org-1",
  "project-b": "org-2",
};

type GatewayAsk = Parameters<GatewayApi["getHiddenPersonalUsage"]>[0];

/**
 * The service over a gateway that hides `vk-<organization>` and records each ask; in each of
 * `seesOthersIn` the reader sees others, so nothing is hidden there.
 */
function serviceOver({
  gatewayOutage,
  projectsOutage,
  bound = true,
  seesOthersIn = [],
}: {
  gatewayOutage?: Error;
  projectsOutage?: Error;
  bound?: boolean;
  seesOthersIn?: readonly string[];
} = {}) {
  const asked: GatewayAsk[] = [];
  const gateway = createApiFixture<GatewayApi>({
    getHiddenPersonalUsage: async (input) => {
      asked.push(input);
      if (gatewayOutage) throw gatewayOutage;
      if (seesOthersIn.includes(input.organizationId)) {
        return { seesOthers: true, virtualKeyIds: [], budgetIds: [] };
      }
      return { seesOthers: false, virtualKeyIds: [`vk-${input.organizationId}`], budgetIds: [] };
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

type Validation = { tables: string[] };

const TOTALS = { tables: ["analytics.gateway_budget_totals"] };
const MEMBERS_OUT =
  "NOT (Scope = 'group' AND ({lwql_reader_user:String} = '' OR " +
  "splitByChar(':', splitByChar('|', ScopeId)[1])[2] != {lwql_reader_user:String}))";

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
  validation?: Validation;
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

      const filters = await filtersFor({
        service,
        validation: { tables: ["analytics.traces"] },
      });

      expect(filters.rowFilters.size).toBe(0);
      expect(filters.parameters).toEqual({});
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
      expect(filters.rowFilters.get("analytics.gateway_request_spend")?.sql).toBe(
        "NOT has({lwql_hidden_keys:Array(String)}, VirtualKeyId)",
      );
      expect(filters.parameters).toEqual({
        lwql_hidden_keys: ["vk-org-1", "vk-org-2"],
        lwql_reader_user: "usr-ana",
      });
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("keeps the ledger and the totals to the reader's own GROUP buckets", async () => {
      const { service } = serviceOver();

      const filters = await filtersFor({ service, validation: TOTALS });

      expect(filters.rowFilters.get("analytics.gateway_budget_totals")?.sql).toContain(MEMBERS_OUT);
      expect(filters.parameters).toEqual({
        lwql_hidden_keys: ["vk-org-1"],
        lwql_reader_user: "usr-ana",
      });
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("leaves other members' GROUP buckets out when any organization does", async () => {
      const { service } = serviceOver({ seesOthersIn: ["org-2"] });

      const filters = await filtersFor({
        service,
        projectIds: ["project-a", "project-b"],
        validation: TOTALS,
      });

      expect(filters.rowFilters.get("analytics.gateway_budget_totals")?.sql).toBe(MEMBERS_OUT);
    });

    /** @scenario "A reader who sees every key's spend gets no filter" */
    it("filters no GROUP bucket when the reader sees others in every organization", async () => {
      const { service } = serviceOver({ seesOthersIn: ["org-1", "org-2"] });

      const filters = await filtersFor({
        service,
        projectIds: ["project-a", "project-b"],
        validation: TOTALS,
      });

      expect(filters.rowFilters.size).toBe(0);
      expect(filters.parameters).toEqual({});
    });

    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it.each([
      ["names no reader", "no one"],
      ["is an API key acting for no user", { kind: "apiKey", apiKeyId: "key-1", userId: null }],
    ] as const)("binds an empty reader when the run %s", async (_case, reader) => {
      const { service } = serviceOver();

      const filters = await filtersFor({ service, reader, validation: TOTALS });

      expect(filters.parameters).toMatchObject({ lwql_reader_user: "" });
    });
  });

  describe("given a run over several projects", () => {
    const ana = { kind: "member", userId: "usr-ana" } as const;
    const ben = { kind: "member", userId: "usr-ben" } as const;
    const key = { kind: "apiKey", apiKeyId: "key-1", userId: "usr-ana" } as const;
    const protectionsOf = (reader?: Reader) => ({
      catalogue: EVERY_CATALOGUE_PERMISSION,
      ...(reader ? { reader } : {}),
    });

    /** @scenario "An aggregate keeps its reader only when every project names the same one" */
    it.each([
      ["the same member", [ana, ana], ana],
      ["the same API key", [key, { ...key }], key],
      ["different members", [ana, ben], { kind: "projectKey" }],
      ["two keys of one user", [key, { ...key, apiKeyId: "key-2" }], { kind: "projectKey" }],
      ["a member and that user's key", [ana, key], { kind: "projectKey" }],
      ["a reader and none", [ana, undefined], { kind: "projectKey" }],
    ] as const)("asks the gateway as the right reader for %s", async (_case, readers, asker) => {
      const { service, asked } = serviceOver();
      const protections = strictestLangWatchQLProtections(readers.map(protectionsOf));

      await service.filtersFor({
        database: "analytics",
        validation: SPEND,
        projectIds: ["project-a"],
        protections,
      });

      expect(asked.map(({ reader }) => reader)).toEqual([asker]);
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
