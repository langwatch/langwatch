/**
 * The `conversations` view: trace_analytics grouped by conversation, keyed by its latest trace,
 * and its floored twin cutting the source before the grouping.
 * @see specs/lwql/conversations-view.feature
 */
import { describe, expect, it } from "vitest";

import { hasTraceIdsTwin } from "../../../../rules/lwql-dedup-trace-ids.rules.ts";
import { pickLwqlViewByName } from "../../../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLNames } from "../../../../services/langwatch-ql-access-model.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../../lwql-catalogue/rules/lwql-source-alias.rules.ts";
import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../langwatch-ql-view-twin-statements.service.ts";

const NAMES: LangWatchQLNames = {
  database: "langwatch",
  restrictedUser: "langwatch_lwql",
  settingsProfile: "lwql_restricted",
  keyMapTable: "lwql_api_key_tenant_map",
  tenantSetting: "custom_api_key_hash",
};
const SOURCE_DATABASE = "langwatch";
const src = (column: string) => `${LWQL_SOURCE_ALIAS}.\`${column}\``;

const view = pickLwqlViewByName("conversations");
if (!view) throw new Error("conversations is not in the catalog");
const conversations = view;
const input = {
  names: NAMES,
  sourceDatabase: SOURCE_DATABASE,
  view: conversations,
  dedup: SHIPPED_LWQL_DEDUP,
};
const sql = LangWatchQLViewStatementsService.create().viewStatement(input);
const twins = LangWatchQLViewTwinStatementsService.create().flooredViewStatements(input);

describe("given the conversations view", () => {
  describe("when its statement is rendered", () => {
    /** @scenario "conversations holds one row per conversation of trace_analytics" */
    it("groups trace_analytics by tenant and conversation, with no FINAL", () => {
      expect(sql).toMatch(/^CREATE OR REPLACE VIEW langwatch\.conversations\n/);
      expect(sql).toContain(`FROM langwatch.trace_analytics AS ${LWQL_SOURCE_ALIAS}\n`);
      expect(sql).toContain(`\nGROUP BY ${src("TenantId")}, ${src("ConversationId")}`);
      expect(sql).not.toContain("FINAL");
    });

    /** @scenario "A trace without a conversation id is left out" */
    it("leaves out every trace whose conversation id is null or empty, before grouping", () => {
      expect(sql).toContain(`\nWHERE ${src("ConversationId")} != ''`);
      expect(sql.indexOf("WHERE")).toBeLessThan(sql.indexOf("GROUP BY"));
    });

    /** @scenario "conversations holds one row per conversation of trace_analytics" */
    it("keys the row by the latest trace and reads every measure idempotently over versions", () => {
      expect(sql).toContain(
        `argMax(${src("TraceId")}, (${src("OccurredAt")}, ${src("TraceId")})) AS \`TraceId\``,
      );
      expect(sql).toContain(`uniqExact(${src("TraceId")}) AS \`TraceCount\``);
      expect(sql).toContain(`min(${src("OccurredAt")}) AS \`FirstTraceAt\``);
      expect(sql).toContain(`max(${src("OccurredAt")}) AS \`LastTraceAt\``);
      expect(sql).toContain(`arraySort(groupUniqArrayArray(${src("Models")})) AS \`Models\``);
      expect(sql).not.toMatch(/\bsum\(/);
      expect(conversations.columns.map(({ name }) => name)).not.toContain("TotalCost");
    });

    /** @scenario "Archived and deleted traces leave a conversation before it is grouped" */
    it("leaves removed traces out before the grouping", () => {
      const removed = sql.indexOf("trace_removals");
      expect(removed).toBeGreaterThan(0);
      expect(removed).toBeLessThan(sql.indexOf("GROUP BY"));
    });

    /** @scenario "conversations has no trace-ids twin" */
    it("gets no trace-ids twin, which would group only the cut traces", () => {
      expect(hasTraceIdsTwin(conversations)).toBe(false);
    });
  });

  describe("when its floored twin is rendered", () => {
    /** @scenario "A window on LastTraceAt prunes trace_analytics before the grouping" */
    it("bounds trace_analytics.OccurredAt in PREWHERE, before WHERE and GROUP BY", () => {
      expect(twins).toHaveLength(1);
      const [twin = ""] = twins;
      expect(twin).toMatch(/^CREATE OR REPLACE VIEW langwatch\.conversations__floor\n/);
      expect(twin).toContain(
        `FROM langwatch.trace_analytics AS ${LWQL_SOURCE_ALIAS}\n` +
          `PREWHERE ${src("OccurredAt")} >= {lwql_floor:DateTime64(3)}\n` +
          `WHERE ${src("ConversationId")} != ''`,
      );
    });
  });
});
