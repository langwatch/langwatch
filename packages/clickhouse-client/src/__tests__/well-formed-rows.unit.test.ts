import { describe, expect, it } from "vitest";

import { ClickHouseConfigService } from "../config.ts";
import { ClickHouseConnection } from "../connection.ts";
import { routingDriver } from "../routingDriver.ts";
import { createTenantRouter, parseRoutingTable } from "../tenancy.ts";
import { wellFormedRows } from "../wellFormedRows.ts";

const HIGH = "\ud83d";
const LOW = "\ude00";

describe("wellFormedRows", () => {
  /** @scenario "Every routed insert replaces half of a character pair" */
  it.each([
    ["at the end", `😀 cut ${HIGH}`, "😀 cut \ufffd"],
    ["in the middle", `😀 cut ${HIGH} on`, "😀 cut \ufffd on"],
    ["before a quote", `"😀 cut ${HIGH}"`, '"😀 cut \ufffd"'],
    ["before a whole emoji", `${HIGH}😀`, "\ufffd😀"],
    ["as the second half alone", `😀 cut ${LOW} on`, "😀 cut \ufffd on"],
  ])("replaces a half %s and keeps whole emoji", (_where, text, expected) => {
    expect(wellFormedRows([{ Text: text }])).toEqual([{ Text: expected }]);
  });

  /** @scenario "Every routed insert replaces half of a character pair" */
  it("reaches map keys, map values, lists and nested objects", () => {
    expect(
      wellFormedRows([
        { Attributes: { [`k${HIGH}`]: "v" } },
        { Attributes: { k: `v${HIGH}` } },
        { Models: ["ok", `m${HIGH}`], Payload: { deep: [{ text: LOW }] } },
      ]),
    ).toEqual([
      { Attributes: { "k\ufffd": "v" } },
      { Attributes: { k: "v\ufffd" } },
      { Models: ["ok", "m\ufffd"], Payload: { deep: [{ text: "\ufffd" }] } },
    ]);
  });

  /** @scenario "Every routed insert replaces half of a character pair" */
  it("keeps every other value of a repaired row", () => {
    const other = { At: new Date(1_700_000_000_000), Count: 3, Flag: true, None: null };

    expect(wellFormedRows([{ ...other, Text: HIGH }])).toEqual([{ ...other, Text: "\ufffd" }]);
  });

  /** @scenario "Every routed insert replaces half of a character pair" */
  it("copies nothing it does not repair", () => {
    const whole = { Text: "whole 😀", Attributes: { a: "b" } };
    const rows = [whole];

    expect(wellFormedRows(rows)).toBe(rows);
    expect(wellFormedRows([{ Text: HIGH }, whole])[1]).toBe(whole);
  });
});

describe("the routing driver's insert", () => {
  /** @scenario "Every routed insert replaces half of a character pair" */
  it("sends the repaired rows and leaves the caller's own alone", async () => {
    const inserts: unknown[] = [];
    const server = {
      query: async () => ({ json: async () => [], stream: async function* () {} }),
      insert: async (params: unknown) => void inserts.push(params),
      command: async () => undefined,
      close: async () => undefined,
    };
    const connection = ClickHouseConnection.create({
      configuration: ClickHouseConfigService.create().resolve({
        shared: { url: "http://shared.invalid:8123", cluster: "test" },
        privateRoutes: [],
      }),
      router: createTenantRouter({
        table: parseRoutingTable({}),
        directory: { organizationForTenant: async () => "org-shared" },
      }),
      clientFactory: { create: () => server },
    });
    const rows = [{ TenantId: "project-a", Text: `cut ${HIGH}` }];

    try {
      await routingDriver(connection).insert({ tenantId: "project-a", table: "event_log", rows });
    } finally {
      await connection.closeOnce();
    }

    expect(inserts).toMatchObject([{ values: [{ TenantId: "project-a", Text: "cut \ufffd" }] }]);
    expect(rows[0]?.Text).toBe(`cut ${HIGH}`);
  });
});
