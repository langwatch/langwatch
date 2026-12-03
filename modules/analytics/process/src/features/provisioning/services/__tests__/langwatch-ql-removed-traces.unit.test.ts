/**
 * ADR-217 §4: a LangWatchQL view whose source carries `TraceId` leaves removed traces out, and the
 * access model grants and polices the removals table it reads. Pinned as text.
 * @see ../../../../langwatch-ql/__tests__/lwql-removed-traces.integration.test.ts (over ClickHouse)
 */
import { describe, expect, it } from "vitest";

import {
  LWQL_VIEW_CATALOG,
  pickLwqlViewByName,
} from "../../../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../../../services/langwatch-ql-access-model.service.ts";
import type { LangWatchQLViewDefinition } from "../../../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  LangWatchQLRemovedTracesService,
  LWQL_SPEND_VIEWS,
} from "../langwatch-ql-removed-traces.service.ts";
import { LangWatchQLViewProvisioningService } from "../langwatch-ql-view-provisioning.service.ts";
import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../langwatch-ql-view-twin-statements.service.ts";

const removedTraces = LangWatchQLRemovedTracesService.create();
const viewStatements = LangWatchQLViewStatementsService.create();
const twinStatements = LangWatchQLViewTwinStatementsService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();
const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

const SOURCE_DATABASE = "langwatch";
const NAMES: LangWatchQLNames = {
  database: "lwql",
  restrictedUser: "lwql_reader",
  settingsProfile: "lwql_profile",
  keyMapTable: "api_key_tenants",
  tenantSetting: "custom_api_key_hash",
};
const REMOVED_KEYS =
  "SELECT TenantId, TraceId FROM langwatch.trace_removals GROUP BY TenantId, TraceId " +
  "HAVING argMax(State, UpdatedAt) != 'restored'";
const ANTI_JOIN = `(src.\`TenantId\`, ifNull(src.\`TraceId\`, '')) NOT IN (${REMOVED_KEYS})`;
const MASKED_TRACE_ID =
  `if((src.\`TenantId\`, ifNull(src.\`TraceId\`, '')) IN (${REMOVED_KEYS}), '', src.\`TraceId\`) ` +
  "AS `TraceId`";

function shipped(name: string): LangWatchQLViewDefinition {
  const view = pickLwqlViewByName(name);
  if (!view) throw new Error(`the shipped catalogue has no ${name} view`);
  return view;
}

function statementOf(view: LangWatchQLViewDefinition): string {
  return viewStatements.viewStatement({
    names: NAMES,
    sourceDatabase: SOURCE_DATABASE,
    view,
    dedup: SHIPPED_LWQL_DEDUP,
  });
}

function definitionOver(views: readonly LangWatchQLViewDefinition[]) {
  return accessModelDefinition.build({
    names: NAMES,
    passwordSha256Hex: "a".repeat(64),
    namedCollection: {
      collection: "c",
      host: "h",
      port: 5432,
      database: "d",
      user: "u",
      password: "p",
    },
    sourceDatabase: SOURCE_DATABASE,
    views,
  });
}

describe("given the shipped views over trace-bearing tables", () => {
  /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
  it("leaves removed traces out of the traces, spans and evaluations views", () => {
    for (const name of ["traces", "spans", "evaluations", "trace_metrics", "span_metrics"]) {
      expect(statementOf(shipped(name)), name).toContain(`\nWHERE ${ANTI_JOIN}`);
    }
  });

  /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
  it("joins the clause to a view's own predicate rather than opening a second WHERE", () => {
    const sql = statementOf(shipped("coding_tool_results"));

    expect(sql).toContain(`\n  AND ${ANTI_JOIN}`);
    expect(sql.split("\nWHERE ")).toHaveLength(2);
  });

  /** @scenario "LangWatch SQL leaves out an archived trace and answers it again once restored" */
  it("leaves removed traces out of the twins a pass reads too", () => {
    const view = shipped("traces");
    const twins = [
      ...twinStatements.flooredViewStatements({
        names: NAMES,
        sourceDatabase: SOURCE_DATABASE,
        view,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
      ...twinStatements.traceIdsViewStatements({
        names: NAMES,
        sourceDatabase: SOURCE_DATABASE,
        view,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ];

    expect(twins.length).toBeGreaterThan(0);
    for (const twin of twins) expect(twin).toContain(ANTI_JOIN);
  });

  it("renders a view over a source without TraceId unchanged", () => {
    for (const name of ["logs", "trace_metrics_by_minute", "billing_events"]) {
      expect(statementOf(shipped(name)), name).not.toContain("trace_removals");
    }
  });

  it("refuses a view over a trace-bearing source that does not read its TraceId", () => {
    const traces = shipped("traces");
    const blind: LangWatchQLViewDefinition = {
      ...traces,
      name: "traces_without_ids",
      grainColumns: ["TenantId"],
      dedup: { strategy: "none", keyColumns: ["TenantId"] },
      columns: traces.columns.filter((column) => column.name === "TenantId"),
    };

    expect(() => statementOf(blind)).toThrow(/cannot leave archived and deleted traces out/);
  });
});

describe("given the shipped spend views over trace-bearing tables", () => {
  /** @scenario "LangWatch SQL spend totals keep an archived trace's cost without naming the trace" */
  it("keeps every row and blanks the TraceId of a removed trace", () => {
    for (const name of LWQL_SPEND_VIEWS) {
      const sql = statementOf(shipped(name));

      expect(sql, name).toContain(MASKED_TRACE_ID);
      expect(sql, name).not.toContain("NOT IN (");
    }
  });

  it("names only views the catalogue ships over a source carrying TraceId", () => {
    for (const name of LWQL_SPEND_VIEWS) {
      expect(removedTraces.readsTraceRemovals(shipped(name)), name).toBe(true);
    }
  });
});

describe("given the access model over the shipped catalogue", () => {
  const definition = definitionOver(LWQL_VIEW_CATALOG);

  it("grants the restricted identity the removals columns the views read", () => {
    expect(definition.grants.filter((grant) => grant.table === "trace_removals")).toEqual([
      {
        database: SOURCE_DATABASE,
        table: "trace_removals",
        columns: ["TenantId", "TraceId", "State", "UpdatedAt"],
      },
    ]);
  });

  it("polices the removals table by TenantId like every other source", () => {
    const [policy] = definition.rowPolicies.filter((target) => target.table === "trace_removals");

    expect(policy?.database).toBe(SOURCE_DATABASE);
    expect(policy?.predicate).toMatch(/^TenantId IN \(/);
  });

  it("neither grants nor polices the removals table for views without TraceId", () => {
    const views = [shipped("logs"), shipped("trace_metrics_by_minute")];
    const withoutTraces = definitionOver(views);

    expect(withoutTraces.grants.map((grant) => grant.table)).not.toContain("trace_removals");
    expect(
      viewProvisioning
        .sourceTables({ names: NAMES, sourceDatabase: SOURCE_DATABASE, views })
        .map((table) => table.table),
    ).not.toContain("trace_removals");
  });
});
