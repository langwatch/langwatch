/**
 * coding_session_events' join over coding-agent's declarations copy: the old body until a
 * server's copy is marked filled, the copy after, and the views a reconvergence check replaces.
 * @see specs/coding-agent/session-attributes.feature
 */
import {
  CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  SESSION_DECLARATIONS_FILLED_MARKER,
} from "@langwatch/clickhouse-markers";
import { describe, expect, it } from "vitest";

import { flooredViewName } from "../../../../rules/lwql-dedup-floor.rules.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLFilledJoinsService } from "../langwatch-ql-filled-joins.service.ts";
import { LangWatchQLViewProvisioningService } from "../langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../langwatch-ql-view-statements.service.ts";

const filledJoins = LangWatchQLFilledJoinsService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();
const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

const DATABASE = "langwatch";
const NAMES: LangWatchQLNames = {
  database: DATABASE,
  restrictedUser: "langwatch_lwql",
  settingsProfile: "lwql_restricted",
  keyMapTable: "lwql_api_key_tenant_map",
  tenantSetting: "custom_api_key_hash",
};
const EVENTS_VIEW = "coding_session_events";
const COPY = `${DATABASE}.${CODING_AGENT_SESSION_DECLARATIONS_TABLE}`;
const FLOOR = "{lwql_floor:DateTime64(3)}";

/** Each provisioned view or twin's statement by name, for a server with `filled` marked. */
function statements(filled?: readonly string[]): Map<string, string> {
  const rendered = viewProvisioning.setupStatements({
    names: NAMES,
    sourceDatabase: DATABASE,
    dedup: SHIPPED_LWQL_DEDUP,
    ...(filled === undefined ? {} : { filledTables: new Set(filled) }),
  });
  return new Map(
    rendered.map((statement) => [/VIEW \w+\.(\w+)/.exec(statement)?.[1] ?? statement, statement]),
  );
}

describe("given a server whose declarations copy is not marked filled", () => {
  /** @scenario "coding_session_events keeps reading the session events until the copy is marked filled" */
  it("joins the declarations from the session events, in the view and its floored twin", () => {
    const rendered = statements();

    for (const name of [EVENTS_VIEW, flooredViewName(EVENTS_VIEW)]) {
      expect(rendered.get(name)).toContain(`FROM ${DATABASE}.coding_agent_session_events\n`);
      expect(rendered.get(name)).not.toContain(CODING_AGENT_SESSION_DECLARATIONS_TABLE);
    }
  });

  /** @scenario "coding_session_events keeps reading the session events until the copy is marked filled" */
  it("grants and polices the copy all the same, so the switch needs no new grant", () => {
    const definition = accessModelDefinition.build({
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
      sourceDatabase: DATABASE,
    });

    expect(definition.grants).toContainEqual({
      database: DATABASE,
      table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
      columns: [
        "TenantId",
        "SessionId",
        "TimeUnixMs",
        "RecordId",
        "EventKind",
        "Attributes",
        "UpdatedAt",
      ],
    });
    expect(definition.rowPolicies.map(({ table }) => table)).toContain(
      CODING_AGENT_SESSION_DECLARATIONS_TABLE,
    );
  });
});

describe("given a server whose declarations copy is marked filled", () => {
  /** @scenario "coding_session_events reads the declarations copy once coding-agent marks it filled" */
  it("joins the declarations from the copy, read FINAL", () => {
    const sql = statements([CODING_AGENT_SESSION_DECLARATIONS_TABLE]).get(EVENTS_VIEW);
    expect(sql?.replace(/\s+/g, " ")).toContain(`FROM ${COPY} FINAL WHERE EventKind IN `);
  });

  /** @scenario "coding_session_events reads the declarations copy once coding-agent marks it filled" */
  it("bounds the floored twin's copy read to the sessions the session events hold from the floor", () => {
    const sql = statements([CODING_AGENT_SESSION_DECLARATIONS_TABLE]).get(
      flooredViewName(EVENTS_VIEW),
    );
    expect(sql?.replace(/\s+/g, " ")).toContain(
      `FROM ${COPY} FINAL WHERE EventKind IN ` +
        "('user_prompt', 'attributes_declared', 'prompt_attributes_declared') " +
        "AND (TenantId, SessionId) IN (SELECT TenantId, SessionId FROM " +
        `${DATABASE}.coding_agent_session_events WHERE TimeUnixMs >= ${FLOOR})`,
    );
  });

  /** @scenario "coding_session_events reads the declarations copy once coding-agent marks it filled" */
  it("leaves every other view as it renders unmarked", () => {
    const unmarked = statements();
    const marked = statements([CODING_AGENT_SESSION_DECLARATIONS_TABLE]);
    const changed = [...marked].filter(([name, sql]) => unmarked.get(name) !== sql);

    expect(changed.map(([name]) => name).toSorted()).toEqual([
      EVENTS_VIEW,
      flooredViewName(EVENTS_VIEW),
    ]);
  });
});

describe("given the reconvergence check reading a server's mark", () => {
  const reading = filledJoins.readingViews({
    names: NAMES,
    sourceDatabase: DATABASE,
    table: CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  });

  /** @scenario "The next reconvergence switches coding_session_events once the copy is marked" */
  it("reads the mark from the copy's tenantless row", () => {
    const [join] = filledJoins.filledJoins();
    if (!join) throw new Error("no view joins a filled copy");

    expect(filledJoins.markOf({ join, sourceDatabase: DATABASE })).toEqual({
      table: COPY,
      column: "SessionId",
      value: SESSION_DECLARATIONS_FILLED_MARKER,
    });
    expect(reading).toEqual([EVENTS_VIEW, flooredViewName(EVENTS_VIEW)]);
  });

  /** @scenario "The next reconvergence switches coding_session_events once the copy is marked" */
  it("replaces a present view still on the session events once marked, and nothing else", () => {
    expect(
      filledJoins.filledDrift({
        marked: true,
        reading,
        present: [EVENTS_VIEW, flooredViewName(EVENTS_VIEW)],
        naming: [flooredViewName(EVENTS_VIEW)],
      }),
    ).toEqual([EVENTS_VIEW]);
    expect(filledJoins.filledDrift({ marked: true, reading, present: [], naming: [] })).toEqual([]);
  });

  /** @scenario "The next reconvergence switches coding_session_events once the copy is marked" */
  it("puts a view reading an unmarked copy back on the session events", () => {
    expect(
      filledJoins.filledDrift({
        marked: false,
        reading,
        present: reading,
        naming: [EVENTS_VIEW],
      }),
    ).toEqual([EVENTS_VIEW]);
  });
});
