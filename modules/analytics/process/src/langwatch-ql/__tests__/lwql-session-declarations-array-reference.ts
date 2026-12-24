/**
 * coding_session_events as it read before a declaration became a row with its interval:
 * one row of arrays a session and a per-row `arrayLastIndex`, frozen here. The reference the
 * row-equality proofs compare the shipped view against, in a database of its own.
 */

import { CODING_AGENT_SESSION_DECLARATIONS_TABLE } from "@langwatch/clickhouse-markers";

import { LWQL_SOURCE_ALIAS } from "../../features/lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { contentFilteredMapSql, plainStringMapSql } from "../../rules/lwql-content-gating.rules.ts";
import { pickLwqlViewByName } from "../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import type { LangWatchQLClickHouseHarness } from "./lwql-clickhouse-harness.ts";

/** The per-session array relation over `from`, as it shipped before the interval form. */
function arrayDeclarationsOf({
  from,
  sessions,
  floor,
}: {
  from: string;
  sessions: string;
  floor: string | undefined;
}): string {
  const windowSessions =
    floor === undefined
      ? ""
      : `\n    AND (TenantId, SessionId) IN (SELECT TenantId, SessionId FROM ${sessions} WHERE TimeUnixMs >= ${floor})`;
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
  FROM ${from}
  WHERE EventKind IN ('user_prompt', 'attributes_declared', 'prompt_attributes_declared')${windowSessions}
  GROUP BY TenantId, SessionId
)`;
}

/** The shipped view with the array form's relations, join and Attributes column put back. */
export function arrayView(): LangWatchQLViewDefinition {
  const shipped = pickLwqlViewByName("coding_session_events");
  if (!shipped?.join?.filled) throw new Error("coding_session_events no longer joins its copy");
  const { join } = shipped;
  const { filled } = shipped.join;
  return {
    ...shipped,
    join: {
      ...join,
      kind: "LEFT",
      select: ({ table, floor }) => arrayDeclarationsOf({ from: table, sessions: table, floor }),
      on:
        `declared.\`TenantId\` = ${LWQL_SOURCE_ALIAS}.\`TenantId\` AND ` +
        `declared.\`SessionId\` = ${LWQL_SOURCE_ALIAS}.\`SessionId\``,
      filled: {
        ...filled,
        select: ({ table, source, floor }) =>
          arrayDeclarationsOf({ from: `${table} FINAL`, sessions: source, floor }),
      },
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
 * Creates `<database>_<form>[_copy]` holding coding_session_events in the shipped or the array
 * form and its floored twin, joining coding-agent's declarations copy when `readsCopy`, readable
 * by the suite's restricted identity. The views read as the invoker, so row policies still apply.
 */
export async function provisionDeclarationsView({
  harness,
  form,
  readsCopy,
}: {
  harness: LangWatchQLClickHouseHarness;
  form: "shipped" | "arrays";
  readsCopy: boolean;
}): Promise<string> {
  const database = `${harness.names.database}_${form}${readsCopy ? "_copy" : ""}`;
  const shipped = pickLwqlViewByName("coding_session_events");
  if (!shipped) throw new Error("coding_session_events left the catalog");
  await harness.applyAsAdmin([
    `DROP DATABASE IF EXISTS ${database}`,
    `CREATE DATABASE ${database}`,
    ...LangWatchQLViewProvisioningService.create().setupStatements({
      names: { ...harness.names, database },
      sourceDatabase: harness.factDatabase,
      views: [form === "arrays" ? arrayView() : shipped],
      dedup: SHIPPED_LWQL_DEDUP,
      ...(readsCopy ? { filledTables: new Set([CODING_AGENT_SESSION_DECLARATIONS_TABLE]) } : {}),
    }),
    `GRANT SELECT ON ${database}.* TO ${harness.names.restrictedUser}`,
  ]);
  return database;
}
