/**
 * @vitest-environment node
 * @see modules/log/specs/log-processing.feature
 * The stored log count over the migrated ClickHouse: it reads field names, never their text.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseStoredLogContentRepository } from "../clickhouse.stored-log-content.repository.ts";
import {
  logTestClickHouseUrl,
  startMigratedClickHouse,
} from "./support/migrated-log-clickhouse.support.ts";

const HOUR_MS = 60 * 60 * 1000;
const tenantId = `test-stored-log-content-${randomUUID()}`;
const otherTenantId = `${tenantId}-other`;
const since = Date.now() - 48 * HOUR_MS;
const changedAt = since + 24 * HOUR_MS;
const before = since + HOUR_MS;
const after = changedAt + HOUR_MS;

const AGENT_SCOPE = "com.anthropic.claude_code.events";
const filter = {
  logFields: ["prompt", "llm.input_messages"],
  bodyEvents: ["gen_ai.user.message"],
  bodyScopes: [],
};

let clickHouse: ClickHouseClient;
let repository: ClickHouseStoredLogContentRepository;

function row({
  keys = [],
  at = after,
  ...columns
}: {
  keys?: string[];
  at?: number;
  [column: string]: unknown;
}) {
  return {
    TenantId: tenantId,
    RecordId: randomBytes(32).toString("hex"),
    ScopeName: AGENT_SCOPE,
    EventName: "user_prompt",
    BodyType: "string",
    BodyText: "a made-up text",
    AttributeKeys: keys,
    TimeUnixMs: new Date(at).toISOString(),
    DedupVersion: "1",
    ...columns,
  };
}

const resent = row({ keys: ["prompt"] });
const app = { ScopeName: "acme.app", EventName: "chat" };
const message = { ScopeName: "acme.app", EventName: "gen_ai.user.message" };

const ROWS = [
  row({ keys: ["event.name", "prompt"], at: before }),
  resent,
  resent,
  row({ ...app, keys: ["llm.input_messages.0.message.content", "llm.input_messages.1.role"] }),
  row(message),
  row({ ...message, BodyType: "empty" }),
  row({ keys: ["event.name", "retry.0.count"] }),
  row({ keys: ["prompt", "langwatch.privacy.dropped"] }),
  row({ keys: ["prompt"], at: since - HOUR_MS }),
  row({ keys: ["prompt"], TenantId: otherTenantId }),
];

describe.skipIf(!logTestClickHouseUrl)("given stored log records with content fields", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    repository = ClickHouseStoredLogContentRepository.create(
      vendorQueryClient({ vendor: clickHouse, indexes: [] }),
    );
    await clickHouse.insert({ table: "log_records", values: ROWS, format: "JSONEachRow" });
  }, 300_000);

  afterAll(async () => {
    await clickHouse?.command({
      query: "ALTER TABLE log_records DELETE WHERE TenantId IN {tenantIds:Array(String)}",
      query_params: { tenantIds: [tenantId, otherTenantId] },
    });
    await clickHouse?.close();
  });

  /** @scenario "Stored log records are counted by the content fields they hold" */
  it("counts one project's records per scope, event and held fields", async () => {
    const groups = await repository.countFieldGroups({ tenantId, filter, since, changedAt });

    expect(groups).toHaveLength(3);
    expect(groups).toEqual(
      expect.arrayContaining([
        {
          signal: "log",
          scopeName: AGENT_SCOPE,
          recordName: "user_prompt",
          fieldNames: ["prompt"],
          hasBody: true,
          records: 2,
          recordsSinceChange: 1,
          oldestAt: before,
        },
        {
          signal: "log",
          scopeName: "acme.app",
          recordName: "chat",
          fieldNames: ["llm.input_messages"],
          hasBody: true,
          records: 1,
          recordsSinceChange: 1,
          oldestAt: after,
        },
        {
          signal: "log",
          scopeName: "acme.app",
          recordName: "gen_ai.user.message",
          fieldNames: [],
          hasBody: true,
          records: 1,
          recordsSinceChange: 1,
          oldestAt: after,
        },
      ]),
    );
  });
});
