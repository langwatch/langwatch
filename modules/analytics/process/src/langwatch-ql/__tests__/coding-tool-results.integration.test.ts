/**
 * @vitest-environment node
 * The `coding_tool_results` view over the shipped fact tables: a tool-call span
 * joined to the request body the next turn captured, read as one query.
 * @see specs/lwql/coding-agent-views.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  type LangWatchQLPostgresHarness,
  mapPostgresIntoClickHouse,
  selectRows,
  startLangWatchQLClickHouse,
  startLangWatchQLPostgres,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();

const SESSION_ID = "coding-session-1";
const STRING_RESULT = "total 8\ndrwxr-xr-x  2 user user 4096 src";
const BLOCK_RESULT_PARTS = ["first block. ", "second block."];
/** What a tool call printed into a body its trace sent long before the call. */
const LONG_RESULT = "written a month before the call";
const DAY_MS = 86_400_000;

/** `days` from now, as ClickHouse reads a DateTime64(3) literal. */
const at = (days: number) =>
  new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 23).replace("T", " ");

interface ToolResultRow {
  ToolUseId: string;
  ToolName: string;
  Success: number | null;
  SessionId: string;
  OutputText: string;
}

/** What the agent sent on its next turn: the tool results it carried back. */
function requestBody(results: { toolUseId: string; content: unknown }[]): string {
  return JSON.stringify({
    messages: [
      { role: "user", content: "run the tools" },
      {
        role: "user",
        content: results.map(({ toolUseId, content }) => ({
          type: "tool_result",
          tool_use_id: toolUseId,
          content,
        })),
      },
    ],
  });
}

describe("given the coding_tool_results view provisioned over the shipped fact tables", () => {
  let harness: LangWatchQLClickHouseHarness;
  let postgres: LangWatchQLPostgresHarness;
  let tenantA: ClickHouseClient;
  let database: string;

  beforeAll(async () => {
    postgres = await startLangWatchQLPostgres();
    harness = await startLangWatchQLClickHouse({
      suite: "coding-tool-results",
      facts: "migrated",
    });
    database = harness.names.database;
    const facts = harness.factDatabase;
    const now = at(0);

    const toolSpan = ({
      tenantId,
      traceId,
      spanId,
      toolUseId,
      toolName,
      statusCode,
    }: {
      tenantId: string;
      traceId: string;
      spanId: string;
      toolUseId: string;
      toolName: string;
      statusCode: number;
    }) => ({
      ProjectionId: `${tenantId}/${spanId}`,
      TenantId: tenantId,
      TraceId: traceId,
      SpanId: spanId,
      Sampled: 1,
      StartTime: now,
      EndTime: now,
      SpanName: "claude_code.tool",
      ServiceName: "claude-code",
      StatusCode: statusCode,
      SpanAttributes: { tool_use_id: toolUseId, tool_name: toolName },
    });
    const capturedBody = ({
      tenantId,
      traceId,
      body,
      time = now,
    }: {
      tenantId: string;
      traceId: string;
      body: string;
      time?: string;
    }) => ({
      TenantId: tenantId,
      RecordId: `${tenantId}-${traceId}`.padEnd(64, "0"),
      CorrelationTraceId: traceId,
      TimeUnixMs: time,
      EventName: "api_request_body",
      ProviderSessionId: SESSION_ID,
      AttributesJson: JSON.stringify({ body }),
    });

    const a = harness.tenantA.tenantId;
    const b = harness.tenantB.tenantId;
    await harness.admin.insert({
      table: `${facts}.stored_spans`,
      format: "JSONEachRow",
      values: [
        toolSpan({
          tenantId: a,
          traceId: "trace-a",
          spanId: "span-string",
          toolUseId: "toolu_string",
          toolName: "Bash",
          statusCode: 1,
        }),
        toolSpan({
          tenantId: a,
          traceId: "trace-a",
          spanId: "span-blocks",
          toolUseId: "toolu_blocks",
          toolName: "Read",
          statusCode: 2,
        }),
        toolSpan({
          tenantId: a,
          traceId: "trace-uncaptured",
          spanId: "span-uncaptured",
          toolUseId: "toolu_uncaptured",
          toolName: "Grep",
          statusCode: 1,
        }),
        toolSpan({
          tenantId: a,
          traceId: "trace-long",
          spanId: "span-long",
          toolUseId: "toolu_long",
          toolName: "Edit",
          statusCode: 1,
        }),
        toolSpan({
          tenantId: b,
          traceId: "trace-a",
          spanId: "span-other-tenant",
          toolUseId: "toolu_string",
          toolName: "Bash",
          statusCode: 1,
        }),
      ],
    });
    await harness.admin.insert({
      table: `${facts}.log_records`,
      format: "JSONEachRow",
      values: [
        capturedBody({
          tenantId: a,
          traceId: "trace-a",
          body: requestBody([
            { toolUseId: "toolu_string", content: STRING_RESULT },
            {
              toolUseId: "toolu_blocks",
              content: BLOCK_RESULT_PARTS.map((text) => ({ type: "text", text })),
            },
          ]),
        }),
        // A trace whose body predates its tool call by a month, far past any slack on the floor.
        capturedBody({
          tenantId: a,
          traceId: "trace-long",
          body: requestBody([{ toolUseId: "toolu_long", content: LONG_RESULT }]),
          time: at(-30),
        }),
        capturedBody({
          tenantId: b,
          traceId: "trace-a",
          body: requestBody([
            { toolUseId: "toolu_string", content: "OTHER-TENANT-OUTPUT-do-not-leak" },
          ]),
        }),
      ],
    });

    await mapPostgresIntoClickHouse({ harness, postgres });
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: LWQL_VIEW_CATALOG, sourceDatabase: facts });
    tenantA = await harness.restrictedClient({ keyHash: harness.tenantA.keyHash });
  }, 600_000);

  afterAll(async () => {
    await harness?.stop();
    await postgres?.stop();
  });

  describe("when a user reads what the tool calls of a session printed", () => {
    /** @scenario "Read what a tool call printed" */
    it("returns each call's printed text beside its tool and outcome, from one query", async () => {
      const rows = await selectRows<ToolResultRow>(
        tenantA,
        `SELECT ToolUseId, ToolName, Success, SessionId, OutputText ` +
          `FROM ${database}.coding_tool_results ORDER BY ToolUseId`,
      );

      expect(rows).toEqual([
        {
          ToolUseId: "toolu_blocks",
          ToolName: "Read",
          Success: 0,
          SessionId: SESSION_ID,
          OutputText: BLOCK_RESULT_PARTS.join(""),
        },
        {
          ToolUseId: "toolu_long",
          ToolName: "Edit",
          Success: 1,
          SessionId: SESSION_ID,
          OutputText: LONG_RESULT,
        },
        {
          ToolUseId: "toolu_string",
          ToolName: "Bash",
          Success: 1,
          SessionId: SESSION_ID,
          OutputText: STRING_RESULT,
        },
        {
          ToolUseId: "toolu_uncaptured",
          ToolName: "Grep",
          Success: 1,
          SessionId: "",
          OutputText: "",
        },
      ]);
    });

    /** @scenario "Read what a tool call printed" */
    it("never joins a request body captured for another project", async () => {
      const rows = await selectRows<{ OutputText: string }>(
        tenantA,
        `SELECT OutputText FROM ${database}.coding_tool_results`,
      );

      expect(JSON.stringify(rows)).not.toContain("OTHER-TENANT-OUTPUT");
    });
  });

  describe("when a bounded read goes to its floored twin", () => {
    const twin = (floor: string) =>
      `${database}.coding_tool_results__floor(lwql_floor = toDateTime64('${floor}', 3))`;
    const count = async (sql: string) => {
      const [row] = await selectRows<{ n: string }>(tenantA, `SELECT count() AS n FROM (${sql})`);
      return Number(row?.n);
    };

    /** The Bash call's printed text, read through the twin floored `days` from now. */
    const printedWithFloorIn = async (days: number): Promise<string | undefined> => {
      const rows = await selectRows<{ OutputText: string }>(
        tenantA,
        `SELECT OutputText FROM ${twin(at(days))} WHERE ToolUseId = 'toolu_string'`,
      );
      return rows[0]?.OutputText;
    };

    /** @scenario "The floored twin of coding_tool_results joins every request body of the traces with a tool call from its bound" */
    it("joins the request body of a trace with a tool call from the bound", async () => {
      expect(await printedWithFloorIn(-1)).toBe(STRING_RESULT);
    });

    /** @scenario "The floored twin of coding_tool_results joins every request body of the traces with a tool call from its bound" */
    it("joins no request body of a trace whose tool calls all precede the bound", async () => {
      expect(await printedWithFloorIn(1)).toBe("");
    });

    /** @scenario "A tool result's twin returns every request body the view does, however long before the window the trace began" */
    it("returns the view's rows from the bound, a month-old body included", async () => {
      const floor = at(-1);
      const fromFloor = (relation: string) =>
        `SELECT cityHash64(*) AS h FROM ${relation} WHERE StartTime >= toDateTime64('${floor}', 3)`;
      const twinRows = fromFloor(twin(floor));
      const plainRows = fromFloor(`${database}.coding_tool_results`);
      const printed = await selectRows<{ OutputText: string }>(
        tenantA,
        `SELECT OutputText FROM ${twin(floor)} WHERE ToolUseId = 'toolu_long'`,
      );

      expect(await count(twinRows)).toBeGreaterThan(0);
      expect(await count(`${twinRows} EXCEPT ALL ${plainRows}`)).toBe(0);
      expect(await count(`${plainRows} EXCEPT ALL ${twinRows}`)).toBe(0);
      expect(printed).toEqual([{ OutputText: LONG_RESULT }]);
    });
  });
});
