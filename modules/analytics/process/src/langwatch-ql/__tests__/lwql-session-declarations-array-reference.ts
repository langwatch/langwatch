/**
 * coding_session_events as it read before a declaration became a row with its interval:
 * one row of arrays a session and a per-row `arrayLastIndex`, frozen here. The reference the
 * row-equality proofs compare the shipped view against, in a database of its own.
 */

import { LWQL_SOURCE_ALIAS } from "../../features/lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { contentFilteredMapSql, plainStringMapSql } from "../../rules/lwql-content-gating.rules.ts";
import { pickLwqlViewByName } from "../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import type { LangWatchQLClickHouseHarness } from "./lwql-clickhouse-harness.ts";

/** The per-session array relation, as it shipped before the interval form. */
function arrayDeclarationsSql(table: string, floor?: string): string {
  const windowSessions =
    floor === undefined
      ? ""
      : `\n    AND (TenantId, SessionId) IN (SELECT TenantId, SessionId FROM ${table} WHERE TimeUnixMs >= ${floor})`;
  return `SELECT TenantId, SessionId,
  arrayMap(
    (declared, i) -> if(
      declared.2
        AND arrayLast(prompt -> prompt <= declared.1, Prompts) >= declared.1 - toIntervalSecond(30)
        AND arrayLast(prompt -> prompt <= declared.1, Prompts) > if(i = 1, toDateTime64(0, 3), Declarations[i - 1].1),
      arrayLast(prompt -> prompt <= declared.1, Prompts),
      declared.1),
    Declarations, arrayEnumerate(Declarations)) AS TimeUnixMs,
  arrayMap(declared -> declared.3, Declarations) AS Attributes
FROM (
  SELECT TenantId, SessionId,
    arraySort(groupArrayIf(TimeUnixMs, EventKind = 'user_prompt')) AS Prompts,
    arraySort(declared -> declared.1, groupArrayIf(
      (TimeUnixMs, EventKind = 'prompt_attributes_declared', Attributes), EventKind != 'user_prompt')) AS Declarations
  FROM ${table}
  WHERE EventKind IN ('user_prompt', 'attributes_declared', 'prompt_attributes_declared')${windowSessions}
  GROUP BY TenantId, SessionId
)`;
}

/** The shipped view with the array form's join and Attributes column put back. */
function arrayView(): LangWatchQLViewDefinition {
  const shipped = pickLwqlViewByName("coding_session_events");
  if (!shipped?.join) throw new Error("coding_session_events no longer joins its declarations");
  const { join } = shipped;
  return {
    ...shipped,
    join: {
      ...join,
      kind: "LEFT",
      select: arrayDeclarationsSql,
      on:
        `declared.\`TenantId\` = ${LWQL_SOURCE_ALIAS}.\`TenantId\` AND ` +
        `declared.\`SessionId\` = ${LWQL_SOURCE_ALIAS}.\`SessionId\``,
    },
    columns: shipped.columns.map((column) =>
      column.name !== "Attributes"
        ? column
        : {
            ...column,
            expression: (source, joined) => {
              const governing = `arrayLastIndex(at -> at <= ${source("TimeUnixMs")}, ${joined!("TimeUnixMs")})`;
              return plainStringMapSql(
                contentFilteredMapSql(
                  `if(${governing} = 0, ${source("Attributes")}, arrayElement(${joined!("Attributes")}, ${governing}))`,
                ),
              );
            },
          },
    ),
  };
}

/**
 * Creates `<database>_arrays` holding the array form's view and its floored twin, readable by
 * the suite's restricted identity, and returns its name. The views read as the invoker, so the
 * identity's own row policies on the fact table still apply.
 */
export async function provisionArrayDeclarationsView({
  harness,
}: {
  harness: LangWatchQLClickHouseHarness;
}): Promise<string> {
  const database = `${harness.names.database}_arrays`;
  await harness.applyAsAdmin([
    `DROP DATABASE IF EXISTS ${database}`,
    `CREATE DATABASE ${database}`,
    ...LangWatchQLViewProvisioningService.create().setupStatements({
      names: { ...harness.names, database },
      sourceDatabase: harness.factDatabase,
      views: [arrayView()],
      dedup: SHIPPED_LWQL_DEDUP,
    }),
    `GRANT SELECT ON ${database}.* TO ${harness.names.restrictedUser}`,
  ]);
  return database;
}
