/**
 * The client's spans: one per read, insert and command, each naming the server it went to and
 * nothing of the statement.
 * @see specs/ops/clickhouse-statement-tracing.feature
 */
import { describe, expect, it } from "vitest";

import { ClickHouseQueryClient, type ClickHouseQueryClientOptions } from "../client.ts";
import type { QueryDriver } from "../query.ts";
import { StatementReporter, type StatementMetrics } from "../statementReporting.ts";
import { TenantGuard } from "../tenantGuard.ts";
import { type QueryErrorDescriptor, QueryTracer } from "../tracing.ts";

interface RecordedSpan {
  name: string;
  attributes: Record<string, string | number | boolean>;
  errors: QueryErrorDescriptor[];
  ended: boolean;
}

const ACME = "organization_acme";

function tracedClient({
  driver = {},
  options = {},
}: {
  driver?: Partial<QueryDriver>;
  options?: Partial<ClickHouseQueryClientOptions>;
} = {}) {
  const spans: RecordedSpan[] = [];
  const counts: Parameters<StatementMetrics["incrementCount"]>[0][] = [];
  const durations: Parameters<StatementMetrics["observeDuration"]>[0][] = [];
  const client = new ClickHouseQueryClient({
    tenantGuard: new TenantGuard(),
    driver: {
      execute: async () => ({ rows: [] }),
      insert: async () => undefined,
      command: async () => undefined,
      ...driver,
    },
    reporter: new StatementReporter({
      metrics: {
        observeDuration: (input) => durations.push(input),
        incrementCount: (input) => counts.push(input),
      },
    }),
    privateRoutes: new Map([[ACME, "https://writer:secret-login@acme.example:8443/langwatch"]]),
    organizationOf: async (tenantId) => (tenantId === "project_acme" ? ACME : "organization_other"),
    serverAddresses: new Map([
      ["shared", "shared.example"],
      [ACME, "acme.example"],
    ]),
    tracer: new QueryTracer({
      tracer: {
        startSpan: (name) => {
          const span: RecordedSpan = { name, attributes: {}, errors: [], ended: false };
          spans.push(span);
          return {
            setAttribute: (key, value) => {
              span.attributes[key] = value;
            },
            recordError: (error) => span.errors.push(error),
            end: () => {
              span.ended = true;
            },
          };
        },
      },
    }),
    ...options,
  });
  return { client, spans, counts, durations };
}

const read = (tenantId: string) => ({
  tenantId,
  table: "trace_summaries",
  sql: "SELECT TraceId FROM trace_summaries WHERE TenantId = {tenantId:String} AND Name = {name:String}",
  params: { tenantId, name: "made-up customer text" },
});

describe("ClickHouseQueryClient spans", () => {
  describe("given an organization on its own server", () => {
    /** @scenario "A read is a span that names its target and host" */
    it("checks a read's span names the target and the host, and nothing of the statement", async () => {
      const { client, spans } = tracedClient();

      await client.query(read("project_acme"));

      expect(spans).toEqual([
        {
          name: "clickhouse.query",
          attributes: {
            "db.system": "clickhouse",
            "db.operation": "read",
            "db.sql.table": "trace_summaries",
            "db.response.returned_rows": 0,
            "langwatch.tenant_id": "project_acme",
            "langwatch.clickhouse.target": ACME,
            "server.address": "acme.example",
          },
          errors: [],
          ended: true,
        },
      ]);
    });

    it("checks another project's read names the shared server", async () => {
      const { client, spans, counts } = tracedClient();

      await client.query(read("project_other"));

      expect(spans[0]?.attributes).toMatchObject({
        "langwatch.clickhouse.target": "shared",
        "server.address": "shared.example",
      });
      expect(counts).toEqual([{ queryType: "SELECT", target: "shared", outcome: "success" }]);
    });

    /** @scenario "The statement metrics name the target" */
    it("checks the metrics of a read and an insert name the organization", async () => {
      const { client, counts, durations } = tracedClient();

      await client.query(read("project_acme"));
      await client.insert({
        tenantId: "project_acme",
        table: "suite_runs",
        rows: [{ TenantId: "project_acme" }],
      });

      expect(counts).toEqual([
        { queryType: "SELECT", target: ACME, outcome: "success" },
        { queryType: "INSERT", target: ACME, outcome: "success" },
      ]);
      expect(durations).toEqual([
        expect.objectContaining({ table: "trace_summaries", target: ACME }),
        expect.objectContaining({ table: "suite_runs", target: ACME }),
      ]);
    });

    /** @scenario "An insert and a command are spans too" */
    it("checks an insert's span counts its rows, and a command's names its table", async () => {
      const { client, spans } = tracedClient();

      await client.insert({
        tenantId: "project_acme",
        table: "suite_runs",
        rows: [
          { TenantId: "project_acme", Note: "made-up customer text" },
          { TenantId: "project_acme", Note: "made-up customer text" },
        ],
      });
      await client.command({
        tenantId: "project_acme",
        table: "suite_runs",
        sql: "ALTER TABLE suite_runs DELETE WHERE TenantId = {tenantId:String}",
        params: { tenantId: "project_acme" },
      });

      expect(spans.map(({ name, attributes }) => ({ name, attributes }))).toEqual([
        {
          name: "clickhouse.insert",
          attributes: {
            "db.system": "clickhouse",
            "db.operation": "insert",
            "db.operation.batch.size": 2,
            "db.sql.table": "suite_runs",
            "langwatch.tenant_id": "project_acme",
            "langwatch.clickhouse.target": ACME,
            "server.address": "acme.example",
          },
        },
        {
          name: "clickhouse.command",
          attributes: {
            "db.system": "clickhouse",
            "db.operation": "command",
            "db.sql.table": "suite_runs",
            "langwatch.tenant_id": "project_acme",
            "langwatch.clickhouse.target": ACME,
            "server.address": "acme.example",
          },
        },
      ]);
    });
  });

  describe("given a failed insert", () => {
    it("checks the span takes the class and code, and the caller the error itself", async () => {
      const failure = Object.assign(new Error("Memory limit exceeded: made-up customer text"), {
        code: "241",
      });
      const { client, spans } = tracedClient({ driver: { insert: () => Promise.reject(failure) } });

      const written = client.insert({
        tenantId: "project_acme",
        table: "suite_runs",
        rows: [{ TenantId: "project_acme" }],
      });

      await expect(written).rejects.toBe(failure);
      expect(spans[0]).toMatchObject({
        attributes: { "db.operation.batch.size": 1 },
        errors: [{ name: "Error", code: "241" }],
        ended: true,
      });
      expect(JSON.stringify(spans)).not.toContain("made-up customer text");
    });
  });

  describe("given a project whose organization cannot be looked up", () => {
    /** @scenario "A statement whose organisation cannot be placed is still a span" */
    it("checks the read is refused, on a span that names no target", async () => {
      const refusal = new Error("no organization");
      const { client, spans, counts } = tracedClient({
        driver: { execute: () => Promise.reject(refusal) },
        options: { organizationOf: () => Promise.reject(refusal) },
      });

      await expect(client.query(read("project_gone"))).rejects.toBe(refusal);

      expect(spans[0]?.attributes["langwatch.clickhouse.target"]).toBe("unresolved");
      expect(spans[0]?.attributes).not.toHaveProperty("server.address");
      expect(counts).toEqual([{ queryType: "SELECT", target: "unresolved", outcome: "error" }]);
    });
  });
});
