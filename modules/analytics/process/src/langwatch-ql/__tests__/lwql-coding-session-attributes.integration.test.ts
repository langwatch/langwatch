/**
 * @vitest-environment node
 * A dashboard widget's query over `coding_session_events` Attributes: one session's cost split
 * by the Kanban conversation or Laze channel of each turn, read through the provisioned view.
 * @see specs/coding-agent/session-attributes.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  CODING_AGENT_SESSION_DECLARATIONS_TABLE,
  SESSION_DECLARATIONS_FILLED_MARKER,
} from "@langwatch/clickhouse-markers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLFilledJoinsService } from "../../features/provisioning/services/langwatch-ql-filled-joins.service.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { flooredViewName, floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  type LangWatchQLPostgresHarness,
  mapPostgresIntoClickHouse,
  measureQuery,
  selectRows,
  selectScalar,
  startLangWatchQLClickHouse,
  startLangWatchQLPostgres,
} from "./lwql-clickhouse-harness.ts";
import { provisionDeclarationsView } from "./lwql-session-declarations-array-reference.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const filledJoins = LangWatchQLFilledJoinsService.create();

const SESSION_ID = "session-og";
/** A session whose rows were stamped when written and that has no declaration rows. */
const STAMPED_SESSION_ID = "session-stamped";
/** A session whose declarations must not reach back to their prompt. */
const LATE_SESSION_ID = "session-late";
const NOW = Date.now();

const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/** The widget query the usage-analytics docs show. */
const costBySourceQuery = (database: string) => `
  SELECT
    multiIf(
      Attributes['kanban.conversation'] != '', concat('kanban: ', Attributes['kanban.conversation']),
      Attributes['laze.channel'] != '', concat('laze: ', Attributes['laze.channel']),
      'other'
    ) AS Source,
    round(sumIf(CostUsd, EventKind = 'model_call'), 4) AS Cost,
    countIf(EventKind = 'model_call') AS Calls
  FROM ${database}.coding_session_events
  WHERE SessionId = '${SESSION_ID}'
  GROUP BY Source
  ORDER BY Cost DESC
`;

const T0 = NOW - 10 * 60_000;
const OTTER = { "kanban.conversation": "swift-otter" };
const DEPLOYS = { "laze.channel": "deploys", "laze.thread": "msg_1" };

/**
 * Three turns. Each prompt hook declares a moment after its prompt, and the
 * turn's prompt and first model call are written before the declaration.
 */
const EVENTS: { record: string; at: number; kind: string; cost: number }[] = [
  { record: "prompt-a", at: T0, kind: "user_prompt", cost: 0 },
  { record: "call-a1", at: T0 + 300, kind: "model_call", cost: 1.5 },
  { record: "call-a2", at: T0 + 5_000, kind: "model_call", cost: 0.5 },
  { record: "prompt-b", at: T0 + 60_000, kind: "user_prompt", cost: 0 },
  { record: "call-b1", at: T0 + 60_300, kind: "model_call", cost: 0.75 },
  { record: "prompt-c", at: T0 + 120_000, kind: "user_prompt", cost: 0 },
  { record: "call-c1", at: T0 + 120_300, kind: "model_call", cost: 0.25 },
  // Turn d's prompt row has not arrived: its declaration starts at its own time.
  { record: "call-c2", at: T0 + 123_000, kind: "model_call", cost: 0 },
  { record: "call-d1", at: T0 + 126_000, kind: "model_call", cost: 0.125 },
];
const DECLARATIONS: { record: string; at: number; attributes: Record<string, string> }[] = [
  { record: "declare-a", at: T0 + 800, attributes: OTTER },
  { record: "declare-b", at: T0 + 60_800, attributes: DEPLOYS },
  { record: "declare-c", at: T0 + 120_800, attributes: {} },
  { record: "declare-d", at: T0 + 125_800, attributes: { "laze.channel": "late" } },
];

/**
 * Declarations that do not reach back: a prompt hook's set made more than 30 s after its prompt,
 * and a set declared outside the prompt hook just after a prompt.
 */
const LATE_ROWS: [string, number, string, Record<string, string>][] = [
  ["declare-before", T0 - 10_000, "attributes_declared", { "laze.channel": "before" }],
  ["prompt-e", T0, "user_prompt", {}],
  ["call-e1", T0 + 300, "model_call", {}],
  ["declare-e", T0 + 40_000, "prompt_attributes_declared", { "laze.channel": "late" }],
  ["call-e2", T0 + 41_000, "model_call", {}],
  ["prompt-f", T0 + 60_000, "user_prompt", {}],
  ["declare-f", T0 + 60_500, "attributes_declared", { "laze.channel": "handover" }],
  ["call-f1", T0 + 61_000, "model_call", {}],
];

/** A dashboard window opening after turn a's declaration and before its second model call. */
const WINDOW_START = T0 + 3_000;

const M6 = { "agent.name": "m6" };
/** One session declared only after the window opens, and one wholly before the window. */
const M6_ROWS: [string, number, string, string][] = [
  // Prompt before the window, its first call inside it, its only declaration after both.
  ["m6-prompt", T0, "user_prompt", "m6-declared-late"],
  ["m6-call", WINDOW_START + 200, "model_call", "m6-declared-late"],
  ["m6-declare", WINDOW_START + 500, "prompt_attributes_declared", "m6-declared-late"],
  // A session with rows before the window and none inside it.
  ["m6-old-prompt", T0 - 5_000, "user_prompt", "m6-before-only"],
  ["m6-old-declare", T0 - 4_500, "prompt_attributes_declared", "m6-before-only"],
];
const TWICE = { "kanban.conversation": "twice" };
const TIE = { "laze.channel": "tie" };
/** A session before the window whose declaration arrived twice, then two declared at once. */
const REDELIVERED_SESSION_ID = "session-redelivered";
const REDELIVERED_ROWS: [string, number, string, Record<string, string>][] = [
  ["prompt-r", T0 - 120_000, "user_prompt", {}],
  ["call-r1", T0 - 119_700, "model_call", {}],
  ["declare-r", T0 - 119_200, "prompt_attributes_declared", TWICE],
  ["call-r2", T0 - 119_000, "model_call", {}],
  ["declare-tie-a", T0 - 110_000, "attributes_declared", TIE],
  ["declare-tie-b", T0 - 110_000, "attributes_declared", TIE],
  ["call-r3", T0 - 109_000, "model_call", {}],
];

const STAMPED_EARLY = { "agent.name": "stamped" };
const EARLY = { "kanban.conversation": "early" };
/** A session whose first rows, stamped when written, come before its first declaration. */
const EARLY_SESSION_ID = "session-early";
const EARLY_ROWS: [string, number, string, Record<string, string>][] = [
  ["prompt-s", T0 - 60_000, "user_prompt", STAMPED_EARLY],
  ["call-s1", T0 - 59_700, "model_call", STAMPED_EARLY],
  // 40 s after its prompt: it starts at its own time, so the rows above keep their own set.
  ["declare-s", T0 - 20_000, "prompt_attributes_declared", EARLY],
  ["call-s2", T0 - 19_000, "model_call", STAMPED_EARLY],
];

/** Older sessions with prompts and declarations only, weeks before the window. */
const HISTORY_SESSIONS = 400;
const HISTORY_ROWS_PER_SESSION = 100;
const HISTORY_ROWS = HISTORY_SESSIONS * HISTORY_ROWS_PER_SESSION;
const HISTORY_AT = NOW - 21 * 86_400_000;

/** A widget's read of every session's prompts and calls, bounded below as a dashboard bounds it. */
const windowQuery = (database: string) => `
  SELECT trimRight(RecordId, '0') AS RecordId, Attributes
  FROM ${database}.coding_session_events AS events
  WHERE events.TimeUnixMs >= toDateTime64('${at(WINDOW_START)}', 3)
    AND EventKind IN ('user_prompt', 'model_call')
  ORDER BY TimeUnixMs, RecordId
`;

/** Every row of every kind at or after a bound, as a floored read sees it. */
const everyRowFrom = (database: string, bound: number) => `
  SELECT SessionId, trimRight(RecordId, '0') AS RecordId, EventKind, Attributes
  FROM ${database}.coding_session_events AS events
  WHERE events.TimeUnixMs >= toDateTime64('${at(bound)}', 3)
  ORDER BY SessionId, TimeUnixMs, RecordId
`;
/** The window's bound, and one before every session but the history's. */
const FLOOR_BOUNDS = [WINDOW_START, T0 - 200_000];

describe("given one session that talks in a Kanban conversation and a Laze channel", () => {
  let harness: LangWatchQLClickHouseHarness;
  let postgres: LangWatchQLPostgresHarness;
  let tenantA: ClickHouseClient;
  let database: string;
  /** The per-session array form, read with `arrayLastIndex`: the reference for row equality. */
  let arrayReference: string;

  beforeAll(async () => {
    postgres = await startLangWatchQLPostgres();
    harness = await startLangWatchQLClickHouse({
      suite: "coding-session-attributes",
      facts: "migrated",
    });
    database = harness.names.database;
    const facts = harness.factDatabase;
    const row = (
      tenantId: string,
      record: string,
      atMs: number,
      kind: string,
      fields: { cost?: number; attributes?: Record<string, string>; sessionId?: string },
    ) => ({
      TenantId: tenantId,
      SessionId: fields.sessionId ?? SESSION_ID,
      TimeUnixMs: at(atMs),
      RecordId: `${tenantId}-${record}`.padEnd(64, "0"),
      EventKind: kind,
      Agent: "claude_code",
      Model: kind === "model_call" ? "claude-opus-5-5" : "",
      CostUsd: fields.cost ?? 0,
      UpdatedAt: at(NOW),
      Attributes: fields.attributes ?? {},
    });
    const a = harness.tenantA.tenantId;
    const insert = (values: ReturnType<typeof row>[]) =>
      harness.admin.insert({
        table: `${facts}.coding_agent_session_events`,
        format: "JSONEachRow",
        values,
      });

    // The rows first, the declarations after: arrival order must not matter.
    await insert(EVENTS.map((event) => row(a, event.record, event.at, event.kind, event)));
    await insert([
      ...DECLARATIONS.map((declared) =>
        row(a, declared.record, declared.at, "prompt_attributes_declared", declared),
      ),
      row(harness.tenantB.tenantId, "declare-other", T0 - 1_000, "attributes_declared", {
        attributes: { "kanban.conversation": "other-tenant" },
      }),
      row(a, "stamped-call", T0, "model_call", {
        cost: 0.5,
        attributes: OTTER,
        sessionId: STAMPED_SESSION_ID,
      }),
      ...LATE_ROWS.map(([record, atMs, kind, attributes]) =>
        row(a, record, atMs, kind, { attributes, sessionId: LATE_SESSION_ID }),
      ),
      ...M6_ROWS.map(([record, atMs, kind, sessionId]) =>
        row(a, record, atMs, kind, {
          attributes: kind === "prompt_attributes_declared" ? M6 : {},
          sessionId,
        }),
      ),
    ]);
    const redelivered = REDELIVERED_ROWS.map(([record, atMs, kind, attributes]) =>
      row(a, record, atMs, kind, { attributes, sessionId: REDELIVERED_SESSION_ID }),
    );
    await insert(redelivered);
    await insert(
      EARLY_ROWS.map(([record, atMs, kind, attributes]) =>
        row(a, record, atMs, kind, { attributes, sessionId: EARLY_SESSION_ID }),
      ),
    );
    // The same declaration again, a later version of the same row, in a part of its own.
    await insert(
      redelivered
        .filter((written) => written.EventKind === "prompt_attributes_declared")
        .map((written) => ({ ...written, UpdatedAt: at(NOW + 1_000) })),
    );

    await harness.applyAsAdmin([
      `INSERT INTO ${facts}.coding_agent_session_events ` +
        `(TenantId, SessionId, TimeUnixMs, RecordId, EventKind, Agent, UpdatedAt, Attributes) ` +
        `SELECT '${a}', concat('history-', leftPad(toString(intDiv(number, ${HISTORY_ROWS_PER_SESSION})), 4, '0')), ` +
        `toDateTime64('${at(HISTORY_AT)}', 3) + toIntervalMillisecond(number), ` +
        `toFixedString(concat('history-', toString(number)), 64), ` +
        `if(number % 2 = 0, 'user_prompt', 'prompt_attributes_declared'), 'claude_code', ` +
        `toDateTime64('${at(NOW)}', 3), map('agent.name', toString(number % 13)) ` +
        `FROM numbers(${HISTORY_ROWS})`,
    ]);

    await mapPostgresIntoClickHouse({ harness, postgres });
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: LWQL_VIEW_CATALOG, sourceDatabase: facts });
    arrayReference = await provisionDeclarationsView({ harness, form: "arrays", readsCopy: false });
    tenantA = await harness.restrictedClient({ keyHash: harness.tenantA.keyHash });
  }, 600_000);

  afterAll(async () => {
    await harness?.stop();
    await postgres?.stop();
  });

  /** @scenario A turn's first rows carry the set its prompt hook declared */
  it("gives each turn's prompt and first model call the set its prompt hook declared", async () => {
    const rows = await selectRows<{ RecordId: string; Attributes: Record<string, string> }>(
      tenantA,
      `SELECT trimRight(RecordId, '0') AS RecordId, Attributes FROM ${database}.coding_session_events ` +
        `WHERE SessionId = '${SESSION_ID}' AND EventKind IN ('user_prompt', 'model_call') ` +
        `ORDER BY TimeUnixMs`,
    );

    const a = harness.tenantA.tenantId;
    expect(rows).toEqual([
      { RecordId: `${a}-prompt-a`, Attributes: OTTER },
      { RecordId: `${a}-call-a1`, Attributes: OTTER },
      { RecordId: `${a}-call-a2`, Attributes: OTTER },
      { RecordId: `${a}-prompt-b`, Attributes: DEPLOYS },
      { RecordId: `${a}-call-b1`, Attributes: DEPLOYS },
      { RecordId: `${a}-prompt-c`, Attributes: {} },
      { RecordId: `${a}-call-c1`, Attributes: {} },
      { RecordId: `${a}-call-c2`, Attributes: {} },
      { RecordId: `${a}-call-d1`, Attributes: { "laze.channel": "late" } },
    ]);
  });

  /** @scenario A row no declaration governs keeps the set stored on it */
  it("keeps the set stored on a row no declaration governs", async () => {
    const rows = await selectRows<{ Attributes: Record<string, string> }>(
      tenantA,
      `SELECT Attributes FROM ${database}.coding_session_events ` +
        `WHERE SessionId = '${STAMPED_SESSION_ID}'`,
    );

    expect(rows).toEqual([{ Attributes: OTTER }]);

    const early = await selectRows<{ RecordId: string; Attributes: Record<string, string> }>(
      tenantA,
      `SELECT trimRight(RecordId, '0') AS RecordId, Attributes FROM ${database}.coding_session_events ` +
        `WHERE SessionId = '${EARLY_SESSION_ID}' AND EventKind IN ('user_prompt', 'model_call') ` +
        `ORDER BY TimeUnixMs`,
    );
    const a = harness.tenantA.tenantId;
    expect(early).toEqual([
      { RecordId: `${a}-prompt-s`, Attributes: STAMPED_EARLY },
      { RecordId: `${a}-call-s1`, Attributes: STAMPED_EARLY },
      { RecordId: `${a}-call-s2`, Attributes: EARLY },
    ]);
  });

  const flooredEveryRow = (from: string, bound: number) =>
    floorLangWatchQLDedup({
      sql: everyRowFrom(from, bound),
      database: from,
      views: LWQL_VIEW_CATALOG,
    });

  /** Every row of `from`, the history sessions one digest each, and its twin's rows per bound. */
  const everyRowOf = async (from: string) => {
    // A read returns 10,000 rows at most.
    const [rows, history, count] = await Promise.all([
      selectRows(
        tenantA,
        `SELECT SessionId, trimRight(RecordId, '0') AS RecordId, EventKind, Attributes ` +
          `FROM ${from}.coding_session_events WHERE SessionId NOT LIKE 'history-%' ` +
          `ORDER BY SessionId, TimeUnixMs, RecordId`,
      ),
      selectRows(
        tenantA,
        `SELECT SessionId, count() AS n, toString(sum(cityHash64(RecordId, toString(Attributes)))) AS digest ` +
          `FROM ${from}.coding_session_events WHERE SessionId LIKE 'history-%' ` +
          `GROUP BY SessionId ORDER BY SessionId`,
      ),
      selectScalar<string>(tenantA, `SELECT count() AS value FROM ${from}.coding_session_events`),
    ]);
    const twins = await Promise.all(
      FLOOR_BOUNDS.map((bound) => selectRows(tenantA, flooredEveryRow(from, bound))),
    );
    return { rows, history, count, twins };
  };

  /** `from` holds every row once with the set `reference` gives it, whole and floored. */
  const expectEveryRowAsIn = async ({ from, reference }: { from: string; reference: string }) => {
    const [read, expected] = await Promise.all([everyRowOf(from), everyRowOf(reference)]);
    const sourceCount = await selectScalar<string>(
      harness.admin,
      `SELECT count() AS value FROM ${harness.factDatabase}.coding_agent_session_events FINAL ` +
        `WHERE TenantId = '${harness.tenantA.tenantId}'`,
    );

    expect(flooredEveryRow(reference, WINDOW_START)).toContain(
      `${flooredViewName("coding_session_events")}(`,
    );
    expect(read.rows).toEqual(expected.rows);
    expect(read.history).toHaveLength(HISTORY_SESSIONS);
    expect(read.history).toEqual(expected.history);
    expect(read.count).toBe(expected.count);
    expect(read.count).toBe(sourceCount);
    for (const [index, bound] of FLOOR_BOUNDS.entries()) {
      const twin = read.twins[index]!;
      expect(twin.length).toBeGreaterThan(0);
      expect(twin).toEqual(expected.twins[index]);
      expect(twin).toEqual(await selectRows(tenantA, everyRowFrom(from, bound)));
    }
  };

  /** @scenario Every row carries the set of the newest declaration that took effect at or before it */
  it("gives every row, whole and windowed, the set the per-session array form gave it", async () => {
    // A database of its own: the filled-copy case below re-provisions the suite's views.
    const events = await provisionDeclarationsView({ harness, form: "shipped", readsCopy: false });
    await expectEveryRowAsIn({ from: events, reference: arrayReference });
  });

  /** @scenario Every row carries the set of the newest declaration that took effect at or before it */
  it("gives every row the same set when both forms read coding-agent's filled copy", async () => {
    const [copy, arrayCopy] = await Promise.all([
      provisionDeclarationsView({ harness, form: "shipped", readsCopy: true }),
      provisionDeclarationsView({ harness, form: "arrays", readsCopy: true }),
    ]);
    const bodies = await selectRows<{ body: string }>(
      harness.admin,
      `SELECT create_table_query AS body FROM system.tables ` +
        `WHERE database IN ('${copy}', '${arrayCopy}') ` +
        `AND name IN ('coding_session_events', '${flooredViewName("coding_session_events")}')`,
    );

    expect(bodies).toHaveLength(4);
    for (const { body } of bodies) {
      expect(body).toContain(`${CODING_AGENT_SESSION_DECLARATIONS_TABLE} FINAL`);
    }
    await expectEveryRowAsIn({ from: copy, reference: arrayCopy });
    await expectEveryRowAsIn({ from: copy, reference: arrayReference });
  });

  /** @scenario A declaration written twice governs once */
  it("gives a twice-written declaration's turn its set, each row once", async () => {
    const rows = await selectRows<{ RecordId: string; Attributes: Record<string, string> }>(
      tenantA,
      `SELECT trimRight(RecordId, '0') AS RecordId, Attributes FROM ${database}.coding_session_events ` +
        `WHERE SessionId = '${REDELIVERED_SESSION_ID}' ORDER BY TimeUnixMs, RecordId`,
    );

    const a = harness.tenantA.tenantId;
    expect(rows).toEqual([
      { RecordId: `${a}-prompt-r`, Attributes: TWICE },
      { RecordId: `${a}-call-r1`, Attributes: TWICE },
      { RecordId: `${a}-declare-r`, Attributes: TWICE },
      { RecordId: `${a}-call-r2`, Attributes: TWICE },
      { RecordId: `${a}-declare-tie-a`, Attributes: TIE },
      { RecordId: `${a}-declare-tie-b`, Attributes: TIE },
      { RecordId: `${a}-call-r3`, Attributes: TIE },
    ]);
  });

  const lateSessionRows = () =>
    selectRows<{ RecordId: string; Attributes: Record<string, string> }>(
      tenantA,
      `SELECT trimRight(RecordId, '0') AS RecordId, Attributes FROM ${database}.coding_session_events ` +
        `WHERE SessionId = '${LATE_SESSION_ID}' AND EventKind IN ('user_prompt', 'model_call') ` +
        `ORDER BY TimeUnixMs`,
    );

  /** @scenario A prompt hook's late declaration starts when it was made */
  it("leaves a prompt more than 30 seconds before the declaration with the set before it", async () => {
    const a = harness.tenantA.tenantId;
    expect((await lateSessionRows()).slice(0, 3)).toEqual([
      { RecordId: `${a}-prompt-e`, Attributes: { "laze.channel": "before" } },
      { RecordId: `${a}-call-e1`, Attributes: { "laze.channel": "before" } },
      { RecordId: `${a}-call-e2`, Attributes: { "laze.channel": "late" } },
    ]);
  });

  /** @scenario A set declared outside the prompt hook starts when it was declared */
  it("starts a set declared outside the prompt hook at its own time", async () => {
    const a = harness.tenantA.tenantId;
    expect((await lateSessionRows()).slice(3)).toEqual([
      { RecordId: `${a}-prompt-f`, Attributes: { "laze.channel": "late" } },
      { RecordId: `${a}-call-f1`, Attributes: { "laze.channel": "handover" } },
    ]);
  });

  /** @scenario "A dashboard groups a session's cost by an attribute" */
  it("splits the session's cost by where each turn came from", async () => {
    const rows = await selectRows<Record<string, unknown>>(tenantA, costBySourceQuery(database));

    expect(
      rows.map((row) => ({
        source: row.Source,
        cost: Number(row.Cost),
        calls: Number(row.Calls),
      })),
    ).toEqual([
      { source: "kanban: swift-otter", cost: 2, calls: 2 },
      { source: "laze: deploys", cost: 0.75, calls: 1 },
      { source: "other", cost: 0.25, calls: 2 },
      { source: "laze: late", cost: 0.125, calls: 1 },
    ]);
  });

  const flooredWindowQuery = () =>
    floorLangWatchQLDedup({ sql: windowQuery(database), database, views: LWQL_VIEW_CATALOG });

  /** @scenario A windowed read keeps the set declared before the window */
  it("gives the window's rows the sets the whole-history view gives them", async () => {
    const a = harness.tenantA.tenantId;
    const wholeHistory = await selectRows<Record<string, unknown>>(tenantA, windowQuery(database));
    const windowed = await selectRows<Record<string, unknown>>(tenantA, flooredWindowQuery());

    expect(windowed).toEqual(wholeHistory);
    expect(windowed).toEqual([
      { RecordId: `${a}-m6-call`, Attributes: M6 },
      { RecordId: `${a}-call-a2`, Attributes: OTTER },
      { RecordId: `${a}-call-e2`, Attributes: { "laze.channel": "late" } },
      { RecordId: `${a}-prompt-b`, Attributes: DEPLOYS },
      { RecordId: `${a}-prompt-f`, Attributes: { "laze.channel": "late" } },
      { RecordId: `${a}-call-b1`, Attributes: DEPLOYS },
      { RecordId: `${a}-call-f1`, Attributes: { "laze.channel": "handover" } },
      { RecordId: `${a}-prompt-c`, Attributes: {} },
      { RecordId: `${a}-call-c1`, Attributes: {} },
      { RecordId: `${a}-call-c2`, Attributes: {} },
      { RecordId: `${a}-call-d1`, Attributes: { "laze.channel": "late" } },
    ]);
  });

  /** @scenario A windowed read reads only the declarations of the window's sessions */
  it("reads none of the declarations of sessions with no rows in the window", async () => {
    const floored = flooredWindowQuery();
    expect(floored).toContain(`${flooredViewName("coding_session_events")}(lwql_floor = `);

    const wholeHistory = await measureQuery({
      harness,
      client: tenantA,
      query: windowQuery(database),
    });
    const windowed = await measureQuery({ harness, client: tenantA, query: floored });

    expect(wholeHistory.rowsRead).toBeGreaterThanOrEqual(HISTORY_ROWS);
    expect(
      windowed.rowsRead,
      `the windowed read read ${windowed.rowsRead} rows, the whole-history one ${wholeHistory.rowsRead}`,
    ).toBeLessThan(HISTORY_ROWS / 2);
  });

  /** @scenario A windowed read keeps the set declared before the window */
  it("matches the whole-history view for a turn declared after the window opens and a session wholly before it", async () => {
    const a = harness.tenantA.tenantId;
    const query = `
      SELECT trimRight(RecordId, '0') AS RecordId, Attributes
      FROM ${database}.coding_session_events AS events
      WHERE events.TimeUnixMs >= toDateTime64('${at(WINDOW_START)}', 3)
        AND events.SessionId IN ('m6-declared-late', 'm6-before-only')
      ORDER BY TimeUnixMs, RecordId
    `;
    const floored = floorLangWatchQLDedup({ sql: query, database, views: LWQL_VIEW_CATALOG });
    expect(floored).toContain(`${flooredViewName("coding_session_events")}(lwql_floor = `);

    const wholeHistory = await selectRows<Record<string, unknown>>(tenantA, query);
    const windowed = await selectRows<Record<string, unknown>>(tenantA, floored);

    expect(windowed).toEqual(wholeHistory);
    expect(windowed).toEqual([
      { RecordId: `${a}-m6-call`, Attributes: M6 },
      { RecordId: `${a}-m6-declare`, Attributes: M6 },
    ]);

    // The same read, database-qualified with no alias, takes the floored twin too.
    const unaliased = `
      SELECT trimRight(RecordId, '0') AS RecordId, Attributes
      FROM ${database}.coding_session_events
      WHERE TimeUnixMs >= toDateTime64('${at(WINDOW_START)}', 3)
        AND SessionId IN ('m6-declared-late', 'm6-before-only')
      ORDER BY TimeUnixMs, RecordId
    `;
    const flooredUnaliased = floorLangWatchQLDedup({
      sql: unaliased,
      database,
      views: LWQL_VIEW_CATALOG,
    });
    expect(flooredUnaliased).toContain(`${flooredViewName("coding_session_events")}(lwql_floor = `);
    expect(await selectRows<Record<string, unknown>>(tenantA, flooredUnaliased)).toEqual(windowed);
  });

  /** @scenario "coding_session_events reads the declarations copy once coding-agent marks it filled" */
  it("answers the same from coding-agent's copy once it is marked filled, and reads less", async () => {
    const facts = harness.factDatabase;
    const copy = `${facts}.${CODING_AGENT_SESSION_DECLARATIONS_TABLE}`;
    const viewBody = async (name: string) => {
      const [row] = await selectRows<{ body: string }>(
        harness.admin,
        "SELECT create_table_query AS body FROM system.tables " +
          `WHERE database = '${database}' AND name = '${name}'`,
      );
      return row?.body ?? "";
    };
    const repository = ClickHouseLangWatchQLProvisioningRepository.create({
      statements: {
        command: async (statement) => {
          await harness.admin.command({ query: statement });
        },
        rows: async (sql, params) =>
          (
            await harness.admin.query({
              query: sql,
              format: "JSONEachRow",
              ...(params ? { query_params: { ...params } } : {}),
            })
          ).json<Record<string, unknown>>(),
        insert: () => Promise.reject(new Error("the proof inserts nothing through it")),
      },
    });
    const [join] = filledJoins.filledJoins();
    if (!join) throw new Error("no view joins a filled copy");
    const mark = filledJoins.markOf({ join, sourceDatabase: facts });
    const before = {
      wholeHistory: await selectRows<Record<string, unknown>>(tenantA, windowQuery(database)),
      windowed: await selectRows<Record<string, unknown>>(tenantA, flooredWindowQuery()),
      cost: await selectRows<Record<string, unknown>>(tenantA, costBySourceQuery(database)),
    };
    // A server reused from an earlier run may hold the mark already.
    await harness.applyAsAdmin([
      `ALTER TABLE ${copy} DELETE WHERE TenantId = '' SETTINGS mutations_sync = 2`,
    ]);

    expect(await repository.holdsFillMark(mark)).toBe(false);
    expect(await viewBody("coding_session_events")).not.toContain(
      CODING_AGENT_SESSION_DECLARATIONS_TABLE,
    );

    await harness.applyAsAdmin([
      `INSERT INTO ${copy} (TenantId, SessionId, _retention_days) ` +
        `VALUES ('', '${SESSION_DECLARATIONS_FILLED_MARKER}', 0)`,
    ]);
    expect(await repository.holdsFillMark(mark)).toBe(true);
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names: harness.names,
        sourceDatabase: facts,
        dedup: SHIPPED_LWQL_DEDUP,
        filledTables: new Set([CODING_AGENT_SESSION_DECLARATIONS_TABLE]),
      }),
    );

    for (const name of ["coding_session_events", flooredViewName("coding_session_events")]) {
      expect(await viewBody(name)).toContain(CODING_AGENT_SESSION_DECLARATIONS_TABLE);
    }
    expect(await selectRows<Record<string, unknown>>(tenantA, windowQuery(database))).toEqual(
      before.wholeHistory,
    );
    expect(await selectRows<Record<string, unknown>>(tenantA, flooredWindowQuery())).toEqual(
      before.windowed,
    );
    expect(await selectRows<Record<string, unknown>>(tenantA, costBySourceQuery(database))).toEqual(
      before.cost,
    );
    const windowed = await measureQuery({ harness, client: tenantA, query: flooredWindowQuery() });
    expect(windowed.rowsRead).toBeLessThan(HISTORY_ROWS / 2);
  });
});
