/**
 * @vitest-environment node
 * @see specs/clickhouse/id-index-reads.feature
 */
import { describe, expect, it } from "vitest";

import { ClickHouseConfigService } from "../config.ts";
import { ClickHouseConnection } from "../connection.ts";
import { FINAL_PRUNING_QUERY } from "../finalPruning.ts";
import type { QueryRequest } from "../query.ts";
import { routingDriver } from "../routingDriver.ts";
import { createTenantRouter, parseRoutingTable } from "../tenancy.ts";

interface Sent {
  readonly query?: string;
  readonly clickhouse_settings?: Record<string, unknown>;
}

const FINAL_READ = "SELECT Id FROM spend FINAL WHERE At >= now()";
const SETTING = "defer_partition_pruning_after_final";

/** A shared server that answers the setting with `rowsForSetting` and records what it is sent. */
function routed({
  rowsForSetting,
  refuse = () => undefined,
}: {
  rowsForSetting: () => unknown[];
  refuse?: () => Error | undefined;
}) {
  const sent: Sent[] = [];
  const answer = async (params: Sent) => {
    sent.push(params);
    const rows = params.query === FINAL_PRUNING_QUERY ? rowsForSetting() : [];
    const refusal = params.query === FINAL_PRUNING_QUERY ? undefined : refuse();
    if (refusal) throw refusal;
    return { json: async () => rows, stream: async function* () {} };
  };
  const connection = ClickHouseConnection.create({
    configuration: ClickHouseConfigService.create().resolve({
      shared: { url: "http://shared.invalid:8123", cluster: "test" },
    }),
    router: createTenantRouter({
      table: parseRoutingTable({}),
      directory: { organizationForTenant: async () => "org_shared" },
    }),
    clientFactory: {
      create: () => ({
        query: answer,
        insert: async () => undefined,
        command: answer,
        close: async () => undefined,
      }),
    },
  });
  return { driver: routingDriver(connection), sent };
}

const read = (sql: string, settings?: QueryRequest["settings"]): QueryRequest => ({
  tenantId: "",
  sql,
  ...(settings === undefined ? {} : { settings }),
});
const asked = (sent: readonly Sent[]) =>
  sent.filter(({ query }) => query === FINAL_PRUNING_QUERY).length;
const namedOn = (sent: readonly Sent[]) =>
  sent
    .filter(({ query }) => query !== FINAL_PRUNING_QUERY)
    .map(({ clickhouse_settings: settings }) => settings?.[SETTING]);

describe("routingDriver FINAL reads", () => {
  describe("given a server that opens every partition for a FINAL read", () => {
    /** @scenario "a FINAL read skips other partitions on a server that opens them all by default" */
    it("names the setting on every FINAL read and asks the server once", async () => {
      const { driver, sent } = routed({ rowsForSetting: () => [{ value: "1" }] });

      await driver.execute(read(FINAL_READ, { max_threads: 1 }));
      for await (const _ of driver.stream(read(FINAL_READ))) void _;

      expect(namedOn(sent)).toEqual([0, 0]);
      expect(sent[1]?.clickhouse_settings).toMatchObject({ max_threads: 1 });
      expect(asked(sent)).toBe(1);
    });

    /** @scenario "a FINAL read skips other partitions on a server that opens them all by default" */
    it("asks nothing for a read without FINAL", async () => {
      const { driver, sent } = routed({ rowsForSetting: () => [{ value: "1" }] });

      await driver.execute(read("SELECT Id, is_final FROM spend"));

      expect(asked(sent)).toBe(0);
      expect(namedOn(sent)).toEqual([undefined]);
    });
  });

  describe("given a server that skips partitions already, or does not know the setting", () => {
    /** @scenario "a server that does not know the partition setting is never sent it" */
    it("sends the read as written", async () => {
      for (const rows of [[{ value: "0" }], []]) {
        const { driver, sent } = routed({ rowsForSetting: () => rows });

        await driver.execute(read(FINAL_READ));

        expect(namedOn(sent)).toEqual([undefined]);
      }
    });
  });

  describe("given a server that could not answer, or refuses the setting later", () => {
    /** @scenario "a server that does not know the partition setting is never sent it" */
    it("asks again on the next FINAL read", async () => {
      const answers: (() => unknown[])[] = [
        () => {
          throw new Error("connection reset");
        },
        () => [{ value: "1" }],
        () => [],
      ];
      let refusal: Error | undefined;
      const { driver, sent } = routed({
        rowsForSetting: () => answers.shift()?.() ?? [],
        refuse: () => refusal,
      });
      await driver.execute(read(FINAL_READ));
      refusal = Object.assign(new Error("Unknown setting"), { code: "115" });
      await expect(driver.execute(read(FINAL_READ))).rejects.toThrow("Unknown setting");
      refusal = undefined;
      await driver.execute(read(FINAL_READ));

      expect(namedOn(sent)).toEqual([undefined, 0, undefined]);
      expect(asked(sent)).toBe(3);
    });
  });
});
