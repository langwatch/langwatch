/**
 * Organizations that share one placement, routed by what their row records (ADR-293).
 * Spec: specs/private-dataplane/clickhouse-placement.feature
 */
import { describe, expect, it, vi } from "vitest";

import { ClickHouseQueryClient } from "../client.ts";
import { ClickHouseConfigService } from "../config.ts";
import {
  ClickHouseClientFactory,
  type ClickHouseCloseableClient,
  ClickHouseConnection,
} from "../connection.ts";
import type { QueryDriver } from "../query.ts";
import { createTenantRouter, parseRoutingTable, privateServersOf } from "../tenancy.ts";
import { TenantGuard } from "../tenantGuard.ts";

type Variables = Record<string, string>;

const PLACEMENT = "placement_free1";
const VARIABLE = "CLICKHOUSE_URL__free1__placement_free1";
const PLACEMENT_URL = "https://placement.test:8443/langwatch_free1";
const OWN_URL = "https://own.test:8443/langwatch";
const SHARED_URL = "http://shared.test:8123/langwatch";

/** The organization of `project-<name>` is `org-<name>`. */
const RECORDED: Readonly<Record<string, string>> = {
  "org-acme": PLACEMENT,
  "org-globex": PLACEMENT,
  "org-own": "own",
  "org-both": PLACEMENT,
};

const neverRuns = (): Promise<never> => Promise.reject(new Error("no statement runs here"));
const driver: QueryDriver = { execute: neverRuns, insert: neverRuns, command: neverRuns };

type NamedClient = ClickHouseCloseableClient & { url: string };

class NamedClientFactory extends ClickHouseClientFactory<NamedClient> {
  create({ url }: { url: string }): NamedClient {
    return { url, close: async () => undefined };
  }
}

function connect(environment: Readonly<Record<string, string>>) {
  const table = parseRoutingTable(environment);
  const recordedPrivateDataplaneOf = vi.fn(async (organizationId: string) => ({
    clickhouseLabel: RECORDED[organizationId] ?? null,
    s3Label: null,
  }));
  const connection = ClickHouseConnection.create({
    configuration: ClickHouseConfigService.create().resolve({
      shared: { url: SHARED_URL, cluster: "test" },
      privateRoutes: [...table.routes].map(([organizationId, url]) => ({
        organizationId,
        url,
        cluster: "test",
      })),
      malformedPrivateRoutes: [...(table.malformed ?? [])].map(([organizationId, variable]) => ({
        organizationId,
        variable,
      })),
    }),
    router: createTenantRouter({
      table,
      directory: {
        organizationForTenant: async (tenantId) => tenantId.replace("project-", "org-"),
        recordedPrivateDataplaneOf,
      },
    }),
    clientFactory: new NamedClientFactory(),
  });
  const client = new ClickHouseQueryClient({
    tenantGuard: new TenantGuard(),
    driver,
    privateRoutes: table.routes,
    organizationOf: (tenantId) => connection.organizationOf(tenantId),
    targetOfOrganization: (organizationId) => connection.targetOfOrganization(organizationId),
    servingServerOf: (organizationId) => connection.servingServerOf(organizationId),
  });
  return { connection, client, recordedPrivateDataplaneOf };
}

const WITH_PLACEMENT = {
  [VARIABLE]: PLACEMENT_URL,
  "CLICKHOUSE_URL__own__org-own": OWN_URL,
  "CLICKHOUSE_URL__own__org-both": OWN_URL,
};

describe("given organizations recorded on a placement whose route is set", () => {
  /** @scenario "An organization on a placement is served from the placement's database" */
  it("serves each from the placement, by project and by organization", async () => {
    const { connection } = connect(WITH_PLACEMENT);

    for (const name of ["acme", "globex"]) {
      expect((await connection.resolve(`project-${name}`)).url).toBe(PLACEMENT_URL);
      expect((await connection.resolveNamedOrganization(`org-${name}`)).url).toBe(PLACEMENT_URL);
    }
    expect((await connection.resolve("project-other")).url).toBe(SHARED_URL);
    expect((await connection.resolveNamedOrganization("org-other")).url).toBe(SHARED_URL);
  });

  /** @scenario "An organization's own route wins over its placement" */
  it("serves one with a route of its own from that route", async () => {
    const { connection } = connect(WITH_PLACEMENT);

    expect((await connection.resolve("project-both")).url).toBe(OWN_URL);
    expect((await connection.resolveNamedOrganization("org-both")).url).toBe(OWN_URL);
    expect(await connection.targetOfOrganization("org-both")).toBe("org-both");
  });

  /** @scenario "Statements of a placement are counted under the placement" */
  it("names the placement as the target of each organization on it", async () => {
    const { client, connection } = connect(WITH_PLACEMENT);

    expect(client.placements()).toEqual([PLACEMENT]);
    expect(await client.targetOf({ tenantId: "project-acme" })).toBe(PLACEMENT);
    expect(await client.targetOf({ tenantId: "project-globex" })).toBe(PLACEMENT);
    expect(await client.targetOf({ tenantId: "project-other" })).toBe("shared");
    expect(await connection.placementOf("project-acme")).toEqual({
      target: PLACEMENT,
      recordedPrivate: true,
      origin: "https://placement.test:8443",
    });
  });

  it("refuses a tenant set over two of its organizations", async () => {
    const { connection } = connect(WITH_PLACEMENT);

    await expect(
      connection.routeTenantSet({
        tenantId: "project-acme",
        tenantIds: ["project-acme", "project-globex"],
      }),
    ).rejects.toMatchObject({ violation: { kind: "tenant-set-spans-organizations" } });
  });

  /** @scenario "One answer says which organizations another server serves" */
  it("puts each organization on exactly one server", async () => {
    const { client } = connect(WITH_PLACEMENT);
    const organizationIds = ["org-acme", "org-globex", "org-own", "org-both", "org-other"];
    const servers = [
      undefined,
      ...privateServersOf({ routes: client.privateRoutes() }).map(({ url }) => url),
    ];

    const servedOn = new Map<string | undefined, string[]>();
    for (const url of servers) {
      const elsewhere = await client.organizationsElsewhere({ organizationIds, url });
      servedOn.set(
        url,
        organizationIds.filter((organizationId) => !elsewhere.includes(organizationId)),
      );
    }

    expect(Object.fromEntries([...servedOn].map(([url, ids]) => [url ?? "shared", ids]))).toEqual({
      shared: ["org-other"],
      [PLACEMENT_URL]: ["org-acme", "org-globex"],
      [OWN_URL]: ["org-own", "org-both"],
    });
  });
});

describe("given an organization on a placement this process cannot reach", () => {
  /** @scenario "One answer says which organizations another server serves" */
  it.each<{ environment: Variables }>([
    { environment: {} },
    { environment: { [VARIABLE]: "no url" } },
    { environment: { CLICKHOUSE_URL__free2__placement_free2: "https://other.test:8443/free2" } },
  ])("puts it on no server a read reaches", async ({ environment }) => {
    const { client } = connect({ ...environment });
    const tenantIds = ["project-acme", "project-other"];

    expect(await client.servingServersOfTenants({ tenantIds })).toEqual(
      new Map([
        ["project-acme", { kind: "unavailable" }],
        ["project-other", { kind: "shared" }],
      ]),
    );
    expect(
      await client.organizationsElsewhere({
        organizationIds: ["org-acme", "org-other"],
        url: undefined,
      }),
    ).toEqual(["org-acme"]);
  });

  /** @scenario "An organization on a placement this process cannot reach is refused" */
  it("names the variable of the identity that lacks the route", async () => {
    const variable = "CLICKHOUSE_READER_URL__free1__placement_free1";
    const router = createTenantRouter({
      table: {
        routes: new Map(),
        skipped: [],
        ambiguous: [],
        missing: new Map([[PLACEMENT, variable]]),
      },
      directory: {
        organizationForTenant: async (tenantId) => tenantId,
        recordedPrivateDataplaneOf: async () => ({ clickhouseLabel: PLACEMENT, s3Label: null }),
      },
    });

    await expect(router.route("org-acme")).rejects.toMatchObject({
      refusal: { organizationId: "org-acme", variable, problem: "missing" },
    });
  });

  /** @scenario "An organization on a placement this process cannot reach is refused" */
  it.each<{ problem: string; environment: Variables }>([
    { problem: "missing", environment: {} },
    { problem: "malformed", environment: { [VARIABLE]: "no url" } },
    {
      problem: "missing",
      environment: { CLICKHOUSE_URL__free2__placement_free2: "https://other.test:8443/free2" },
    },
  ])(
    "refuses it as $problem by project and by organization, and never uses the shared server",
    async ({ problem, environment }) => {
      const { connection } = connect({ ...environment });
      const refusal = { organizationId: "org-acme", variable: VARIABLE, problem };

      await expect(connection.resolve("project-acme")).rejects.toMatchObject({ refusal });
      await expect(connection.resolveNamedOrganization("org-acme")).rejects.toMatchObject({
        refusal,
      });
      expect((await connection.resolveNamedOrganization("org-other")).url).toBe(SHARED_URL);
    },
  );
});

describe("given a deployment with no placement", () => {
  /** @scenario "A process without a placement reads the label of a named organization" */
  it("reads what a named organization was recorded on, but not where it has a route", async () => {
    const { connection, client, recordedPrivateDataplaneOf } = connect({
      "CLICKHOUSE_URL__own__org-own": OWN_URL,
    });

    expect((await connection.resolveNamedOrganization("org-own")).url).toBe(OWN_URL);
    expect((await connection.resolveNamedOrganization("org-other")).url).toBe(SHARED_URL);
    expect(client.placements()).toEqual([]);
    expect(recordedPrivateDataplaneOf.mock.calls).toEqual([["org-other"]]);
  });

  /** @scenario "A named organization is not served while its label cannot be read" */
  it("fails a statement that names an organization when the lookup fails", async () => {
    const { connection, recordedPrivateDataplaneOf } = connect({});
    recordedPrivateDataplaneOf.mockRejectedValue(new Error("Postgres did not answer"));

    await expect(connection.resolveNamedOrganization("org-other")).rejects.toThrow(
      "Postgres did not answer",
    );
    await expect(connection.resolve("project-other")).rejects.toThrow("Postgres did not answer");
  });
});
