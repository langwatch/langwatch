/** The deploy task's own admin connection waits out a server with every query slot taken. */
import type * as Vendor from "@clickhouse/client";
import { clickHouseClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ClickHouseLangWatchQLProvisioningRepository } from "../clickhouse.langwatch-ql-provisioning.repository.ts";

const vendor = vi.hoisted((): { client?: Vendor.ClickHouseClient } => ({}));
vi.mock("@clickhouse/client", async (importOriginal) => {
  const original = await importOriginal<typeof Vendor>();
  return {
    ...original,
    // The double builds its own client through `createClient`, before a test sets one.
    createClient: (...args: Parameters<typeof original.createClient>) =>
      vendor.client ?? original.createClient(...args),
  };
});

const busy = () =>
  Object.assign(new Error("Too many simultaneous queries. Maximum: 50."), {
    code: "202",
    type: "TOO_MANY_SIMULTANEOUS_QUERIES",
  });

const open = () =>
  ClickHouseLangWatchQLProvisioningRepository.open({
    url: "http://clickhouse:8123/langwatch",
    retry: { sleep: () => Promise.resolve(), random: () => 0 },
  });

describe("ClickHouseLangWatchQLProvisioningRepository.open", () => {
  beforeEach(() => {
    delete vendor.client;
  });

  describe("given a server that refuses a provisioning statement for want of a slot", () => {
    /** @scenario "LangWatchQL provisioning waits out a ClickHouse with every query slot taken" */
    it("retries the statement and runs the rest once a slot frees", async () => {
      const command = vi
        .fn()
        .mockRejectedValueOnce(busy())
        .mockRejectedValueOnce(busy())
        .mockResolvedValue(undefined);
      vendor.client = clickHouseClientDouble({ command });

      const result = await open().runStatements({
        statements: [
          "CREATE DATABASE IF NOT EXISTS langwatch",
          "CREATE TABLE IF NOT EXISTS langwatch.t (a UInt8) ENGINE = Memory",
        ],
      });

      expect(result.skipped).toEqual([]);
      expect(command).toHaveBeenCalledTimes(4);
    });
  });

  describe("given a server that refuses a read for want of a slot", () => {
    /** @scenario "LangWatchQL provisioning waits out a ClickHouse with every query slot taken" */
    it("retries the read", async () => {
      const query = vi
        .fn()
        .mockRejectedValueOnce(busy())
        .mockResolvedValue({ json: () => Promise.resolve([]) });
      vendor.client = clickHouseClientDouble({ query });

      await open().readInventory({ database: "langwatch", relations: [], functions: [] });

      expect(query.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("given a statement whose answer was lost after the server may have run it", () => {
    it("fails it instead of running it twice", async () => {
      const command = vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
      vendor.client = clickHouseClientDouble({ command });

      await expect(
        open().runStatements({
          statements: ["CREATE TABLE langwatch.t (a UInt8) ENGINE = Memory"],
        }),
      ).rejects.toMatchObject({ code: "ECONNRESET" });
      expect(command).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a statement the server will never accept", () => {
    it("fails it on the first attempt", async () => {
      const command = vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error("Syntax error"), { code: "62", type: "SYNTAX_ERROR" }),
        );
      vendor.client = clickHouseClientDouble({ command });

      await expect(open().runStatements({ statements: ["CREATE NONSENSE"] })).rejects.toMatchObject(
        { code: "62" },
      );
      expect(command).toHaveBeenCalledTimes(1);
    });
  });
});
