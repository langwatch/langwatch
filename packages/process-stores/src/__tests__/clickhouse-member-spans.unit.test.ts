/**
 * The spans of the ClickHouse member a process opens, from its environment to the exporter.
 * @see specs/ops/clickhouse-statement-tracing.feature
 */
import { createServer, type Server } from "node:http";

import { parseProcessConfig } from "@langwatch/config";
import {
  installTestTracing,
  type InstalledTestTracing,
} from "@langwatch/observability/trace/testing";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { storesOwner } from "../config-owner.ts";
import { openStores } from "../open-stores.ts";
import { PipelineParticipation } from "../pipeline-selection.ts";

const exporter = new InMemorySpanExporter();
let tracing: InstalledTestTracing;
let server: Server;
let port: number;

beforeAll(async () => {
  tracing = installTestTracing({
    provider: new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  });
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.setHeader("Content-Type", "application/x-ndjson");
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No port was bound.");
  ({ port } = address);
});

afterEach(() => exporter.reset());

afterAll(async () => {
  await tracing.uninstall();
  await new Promise((resolve) => server.close(resolve));
});

/** The spans of one fast read, by a process that keeps this share of them. */
async function spansOfOneRead({ share }: { share: string }) {
  const environment = {
    DATABASE_URL: "postgresql://langwatch@database.invalid:5432/langwatch",
    CLICKHOUSE_URL: `http://a-login:a-password@127.0.0.1:${port}/langwatch`,
    CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE: share,
  };
  const resolver = SecretsResolver.over(SecretsChain.start({ environment }).withEnv());
  const { members } = await openStores({
    name: "clickhouse-member-spans-test",
    config: parseProcessConfig({ owners: [storesOwner], environment }).stores,
    secrets: resolver.scopeTo(storesOwner.name, Object.values(storesOwner.secrets)),
    pipelines: PipelineParticipation.producer(),
    production: false,
  });
  try {
    await members.read("clickhouse").query({
      // Belongs to no organization, so no lookup in Postgres places it.
      tenantId: "platform",
      table: "trace_summaries",
      sql: "SELECT 1",
      // A probe statement that reads no tenant table.
      SKIP_TENANT_CHECK: true,
    });
  } finally {
    await members.close();
  }
  return exporter.getFinishedSpans().filter(({ name }) => name === "clickhouse.query");
}

describe("given a process whose ClickHouse URL carries a login", () => {
  /** @scenario "A process sends the host name of its server, and no login" */
  it("sends a read's span with the host name alone", async () => {
    const spans = await spansOfOneRead({ share: "1" });

    expect(spans.map(({ attributes }) => attributes)).toEqual([
      {
        "db.system": "clickhouse",
        "db.operation": "read",
        "db.sql.table": "trace_summaries",
        "db.response.returned_rows": 0,
        "langwatch.tenant_id": "platform",
        "langwatch.skip_tenant_check": true,
        "langwatch.clickhouse.target": "shared",
        "server.address": "127.0.0.1",
      },
    ]);
  });

  /** @scenario "The share of fast statements is a setting" */
  it("sends no span of a fast read at a share of 0", async () => {
    expect(await spansOfOneRead({ share: "0" })).toEqual([]);
  });
});
