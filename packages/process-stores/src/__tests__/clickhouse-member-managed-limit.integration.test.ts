/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse: it states how many statements it runs
 * at once and refuses the next one. The test states the addresses its name resolves to.
 * Specs: specs/private-dataplane/clickhouse-managed-server.feature, clickhouse-placement.feature
 */
import { createServer, type Server } from "node:http";

import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import type * as Observability from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";
import type { ClickHouseConfig } from "../config.ts";
import { cachedTenantDirectory } from "../tenant-directory.ts";

const log = vi.hoisted(() => ({
  warn: vi.fn((_fields: Record<string, unknown>, _message: string) => undefined),
}));
const dns = vi.hoisted(() => ({ addresses: ["127.0.0.1"] }));
vi.mock("node:dns/promises", () => ({
  lookup: () =>
    dns.addresses.length === 0
      ? Promise.reject(new Error("getaddrinfo ENOTFOUND"))
      : Promise.resolve(dns.addresses.map((address) => ({ address, family: 4 }))),
}));
vi.mock("@langwatch/observability", async (importOriginal) => {
  const original = await importOriginal<typeof Observability>();
  return {
    ...original,
    createLogger: (name: string) =>
      Object.assign(Object.create(original.createLogger(name)), { warn: log.warn }),
  };
});

const ORGANIZATION = "org_1";
const OTHER_ORGANIZATION = "org_2";
const PLACEMENT = "placement_free1";
const HOLD_MS = 40;
type Client = ReturnType<typeof buildClickHouse>["value"];
const SHARED_URL = "http://shared.invalid:8123/langwatch";

describe("given an organisation's own server that runs 20 statements at once", () => {
  let server: Server;
  let url: string;
  let inFlight: number;
  let peak: number;
  let refused: number;
  let limitReads: number;
  let userLimit: number;
  let answersLimit: boolean;
  /** The database whose login may not read the limit. */
  let refusedDatabase: string | undefined;
  let serverLimits: Record<string, string>;
  const members: ReturnType<typeof buildClickHouse>[] = [];

  beforeEach(async () => {
    inFlight = 0;
    peak = 0;
    refused = 0;
    limitReads = 0;
    userLimit = 20;
    answersLimit = true;
    refusedDatabase = undefined;
    serverLimits = {};
    dns.addresses = ["127.0.0.1"];
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        response.setHeader("Content-Type", "application/x-ndjson");
        if (body.includes("max_concurrent_queries_for_all_users")) {
          limitReads += 1;
          const database = new URL(request.url ?? "/", "http://server").searchParams.get(
            "database",
          );
          const isAnswered = answersLimit && database !== refusedDatabase;
          response.statusCode = isAnswered ? 200 : 500;
          response.end(
            isAnswered
              ? `{"name":"max_concurrent_queries_for_all_users","max":"${userLimit}"}\n`
              : "Code: 497. (ACCESS_DENIED)",
          );
          return;
        }
        if (body.includes("system.server_settings")) {
          response.statusCode = "refused" in serverLimits ? 500 : 200;
          response.end(
            Object.entries(serverLimits)
              .map(([name, max]) => `${JSON.stringify({ name, max })}\n`)
              .join(""),
          );
          return;
        }
        if (inFlight >= 20) {
          refused += 1;
          response.statusCode = 500;
          response.setHeader("X-ClickHouse-Exception-Code", "202");
          response.end("Code: 202. DB::Exception: (TOO_MANY_SIMULTANEOUS_QUERIES)");
          return;
        }
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        setTimeout(() => {
          inFlight -= 1;
          response.end();
        }, HOLD_MS);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    url = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await Promise.all(members.splice(0).map(async (member) => member.close?.()));
    await new Promise((resolve) => server.close(resolve));
  });

  const openClient = ({
    isManaged,
    poolSizing,
  }: {
    isManaged: boolean;
    poolSizing?: ClickHouseConfig["poolSizing"];
  }) => {
    const member = buildClickHouse({
      config: {
        url: SHARED_URL,
        privateRoutes: [ORGANIZATION, OTHER_ORGANIZATION].map((organizationId) => ({
          organizationId,
          url: `${url}/${organizationId}`,
          ...(isManaged ? { isManaged } : {}),
        })),
        ...(poolSizing === undefined ? {} : { poolSizing }),
      },
      directory: {
        organizationForTenant: (tenantId) =>
          Promise.resolve(tenantId === "project-1" ? ORGANIZATION : OTHER_ORGANIZATION),
      },
    });
    members.push(member);
    return member.value;
  };

  const open = (options: Parameters<typeof openClient>[0]) => {
    const client = openClient(options);
    return (count: number, tenantId = "project-1") =>
      Promise.all(
        Array.from({ length: count }, (_, index) =>
          client.query({
            tenantId,
            sql: `SELECT ${index}`,
            // A bound probe that reads no tenant table.
            SKIP_TENANT_CHECK: true,
          }),
        ),
      );
  };

  describe("when it is managed and more statements than that are sent at once", () => {
    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("sends its share of the limit at most, and none is refused", async () => {
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      expect(await burst(60)).toHaveLength(60);

      // 70% of 20, less the quarter kept for inserts.
      expect(peak).toBe(10);
      expect(refused).toBe(0);
      expect(limitReads).toBe(1);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("divides the limit by the processes that share it", async () => {
      const burst = open({ isManaged: true, poolSizing: { replicas: 3 } });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await burst(20);

      expect(peak).toBe(3);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it.each([
      [{ max_concurrent_queries: "12" }, 6],
      [{ refused: "" }, 10],
    ])("counts a server-wide limit of %j", async (limits, expected) => {
      serverLimits = limits;
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await burst(60);

      expect(peak).toBe(expected);
    });

    /** @scenario "A managed server of several nodes is sent the share of all of them" */
    it.each([
      ["resolves to three addresses", ["10.0.0.1", "10.0.0.2", "10.0.0.3"], 10],
      ["names one address three times", ["10.0.0.1", "10.0.0.1", "10.0.0.1"], 3],
      ["cannot be looked up", [], 3],
    ])("counts the nodes of a name that %s", async (_case, addresses, expected) => {
      dns.addresses = addresses;
      const burst = open({ isManaged: true, poolSizing: { replicas: 3 } });
      await burst(1);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await burst(40);

      expect(peak).toBe(expected);
    });

    /** @scenario "A limit on one kind of statement bounds only that kind" */
    it("holds reads to the limit on reads, and inserts to the limit on all statements", async () => {
      serverLimits = { max_concurrent_select_queries: "10" };
      const client = openClient({ isManaged: true });
      const send = (count: number, statement: () => Promise<unknown>) =>
        Promise.all(Array.from({ length: count }, statement));
      const read = () =>
        client.query({
          tenantId: "project-1",
          sql: "SELECT 1",
          // A bound probe that reads no tenant table.
          SKIP_TENANT_CHECK: true,
        });
      await read();
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await send(40, read);
      expect(peak).toBe(7);

      peak = 0;
      const rows = [{ TenantId: "project-1" }];
      await send(40, () => client.insert({ tenantId: "project-1", table: "event_log", rows }));
      expect(peak).toBe(10);
    });

    /** @scenario "Organizations on one managed server share one bound" */
    it("bounds two organizations on it together, on one read of the limit", async () => {
      const burst = open({ isManaged: true });
      await Promise.all([burst(1), burst(1, "project-2")]);
      await vi.waitFor(() => expect(limitReads).toBe(1));

      await Promise.all([burst(30), burst(30, "project-2")]);

      expect(peak).toBe(10);
      expect(refused).toBe(0);
      expect(limitReads).toBe(1);
    });
  });

  describe("when it is managed and does not say how many it runs", () => {
    /** @scenario "A managed server whose limit cannot be read is sent few statements at once" */
    it("answers every statement, one read at a time", async () => {
      answersLimit = false;
      log.warn.mockClear();

      expect(await open({ isManaged: true })(12)).toHaveLength(12);

      expect(peak).toBe(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ instance: ORGANIZATION }),
        expect.stringContaining("did not answer its statement limit"),
      );
    });

    /** @scenario "A managed server whose limit cannot be read is sent few statements at once" */
    it("raises the bound once a later read is answered", async () => {
      answersLimit = false;
      const timers = vi.spyOn(globalThis, "setTimeout");
      const retryOf = () => timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      const burst = open({ isManaged: true });
      await burst(1);
      await vi.waitFor(() => expect(retryOf()).toBeDefined());
      const retry = retryOf();
      timers.mockRestore();

      answersLimit = true;
      retry?.();
      await vi.waitFor(() => expect(limitReads).toBe(2));
      await burst(60);

      expect(peak).toBe(10);
    });

    /** @scenario "Organizations on one managed server share one bound" */
    it("reads the limit through another organization when the first may not", async () => {
      refusedDatabase = ORGANIZATION;
      const timers = vi.spyOn(globalThis, "setTimeout");
      const retryOf = () => timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      const burst = open({ isManaged: true });
      await burst(1);
      await burst(1, "project-2");
      await vi.waitFor(() => expect(retryOf()).toBeDefined());
      const retry = retryOf();
      timers.mockRestore();

      retry?.();
      await vi.waitFor(() => expect(limitReads).toBe(2));
      await burst(60, "project-2");

      expect(peak).toBe(10);
    });
  });

  describe("when it holds a placement and answers for three nodes to 25 processes", () => {
    let recorded: OrganizationMoveState;
    /** The labels Postgres has of organizations that are on the placement. */
    let labels: Map<string, string>;
    let reported: number[];

    /** Projects 1 and 2 are of organizations 1 and 2; organization 3 has a route of its own. */
    const openMember = () => {
      const member = buildClickHouse({
        config: {
          url: `${url}/shared`,
          privateRoutes: [
            { organizationId: PLACEMENT, label: "free1", url: `${url}/free1`, isManaged: true },
            { organizationId: "org_3", url: `${url}/own`, isManaged: true },
          ],
          poolSizing: { replicas: 25 },
        },
        directory: cachedTenantDirectory({
          organizationForTenant: (tenantId) =>
            Promise.resolve(tenantId.replace("project-", "org_")),
          recordedPrivateDataplaneOf: (organizationId) =>
            Promise.resolve({
              clickhouseLabel: labels.get(organizationId) ?? null,
              s3Label: null,
            }),
        }),
        role: "api",
        moveRecords: {
          read: () => Promise.resolve([recorded]),
          report: ({ report }) => Promise.resolve(void reported.push(report.number)),
        },
      });
      members.push(member);
      return member;
    };

    const read = ({ client, project }: { client: Client; project: string }) =>
      client.query({
        tenantId: project,
        sql: "SELECT 1",
        // A bound probe that reads no tenant table.
        SKIP_TENANT_CHECK: true,
      });
    const insert = ({ client, project }: { client: Client; project: string }) =>
      client.insert({ tenantId: project, table: "event_log", rows: [{ TenantId: project }] });
    const send = (count: number, statement: () => Promise<unknown>) =>
      Promise.all(Array.from({ length: count }, statement));

    /** Records the next phase of the move, and waits until the process follows it. */
    const follow = async (changes: Partial<OrganizationMoveState>) => {
      recorded = { ...recorded, number: recorded.number + 1, ...changes };
      await vi.waitFor(() => expect(reported).toContain(recorded.number), { timeout: 5_000 });
    };

    beforeEach(() => {
      userLimit = 100;
      dns.addresses = ["10.0.0.1", "10.0.0.2", "10.0.0.3"];
      labels = new Map([["org_2", PLACEMENT]]);
      reported = [];
      recorded = {
        organizationId: PLACEMENT,
        members: ["org_1"],
        number: 1,
        phase: "open",
        writeDatabase: null,
        writeRole: null,
        returnRole: null,
        recordedLabel: null,
      };
    });

    /** @scenario "Organizations on a placement share the bound of its server" */
    it("sends eight at once, for its organizations and one with a route of its own", async () => {
      const { value: client } = openMember();
      await Promise.all(["project-2", "project-3"].map((project) => read({ client, project })));
      await vi.waitFor(() => expect(limitReads).toBe(1));
      peak = 0;

      await Promise.all(
        ["project-2", "project-3"].flatMap((project) => [
          send(12, () => read({ client, project })),
          send(12, () => insert({ client, project })),
        ]),
      );

      expect(peak).toBe(8);
      expect(limitReads).toBe(1);
    });

    /** @scenario "An organization that arrives on a placement takes the bound of its server" */
    it("counts one that arrives while the process runs under the same eight", async () => {
      const member = openMember();
      const { value: client } = member;
      await member.answer?.();
      await read({ client, project: "project-1" });
      expect(limitReads).toBe(0);

      await follow({ phase: "held" });
      labels.set("org_1", PLACEMENT);
      await follow({ phase: "open" });
      await Promise.all(["project-1", "project-2"].map((project) => read({ client, project })));
      await vi.waitFor(() => expect(limitReads).toBe(1));
      peak = 0;
      await Promise.all(
        ["project-1", "project-2"].flatMap((project) => [
          send(12, () => read({ client, project })),
          send(12, () => insert({ client, project })),
        ]),
      );

      expect(peak).toBe(8);
      expect(limitReads).toBe(1);
    }, 20_000);
  });

  describe("when it is self-run", () => {
    /** @scenario "A self-run private server keeps the configured bound" */
    it("reads no limit and sends as many as configured", async () => {
      await open({ isManaged: false, poolSizing: { override: 16 } })(40);

      expect(limitReads).toBe(0);
      expect(peak).toBe(12);
    });
  });
});
