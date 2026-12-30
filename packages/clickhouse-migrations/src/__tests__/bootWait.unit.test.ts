/**
 * The wait for a ClickHouse that is still starting, driven with a fake ping
 * and a fake clock so no server is involved.
 *
 * @see ../goose.migration-runner.ts
 * @see ../../../../specs/clickhouse/boot-wait.feature
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_CLICKHOUSE_WAIT_SECONDS,
  isConnectionError,
  MigrationError,
  readClickHouseWaitSeconds,
  redactUrl,
  waitForClickHouseReady,
} from "../goose.migration-runner.ts";

const refused = () =>
  Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:8123"), {
    code: "ECONNREFUSED",
  });

const tooManyQueries = () =>
  Object.assign(
    new Error(
      "Too many simultaneous queries. Maximum: 50. (TOO_MANY_SIMULTANEOUS_QUERIES) (version 25.10)",
    ),
    { code: "202", type: "TOO_MANY_SIMULTANEOUS_QUERIES" },
  );

/** A clock that moves only when the code under test sleeps. */
const fakeClock = () => {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      time += ms;
    },
    sleeps,
  };
};

const SERVER_URL = "http://default:s3cret@clickhouse:8123/";

describe("waitForClickHouseReady", () => {
  describe("given ClickHouse refuses the first connections", () => {
    describe("when the server starts answering", () => {
      /** @scenario "A ClickHouse that starts accepting connections is waited for" */
      it("retries until the ping succeeds and logs without the password", async () => {
        const clock = fakeClock();
        const logs: string[] = [];
        let attempts = 0;

        await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 180,
          ping: async () => {
            attempts += 1;
            if (attempts < 4) throw refused();
          },
          now: clock.now,
          sleep: clock.sleep,
          log: (message) => logs.push(message),
        });

        expect(attempts).toBe(4);
        expect(clock.sleeps).toHaveLength(3);
        expect(logs.length).toBeGreaterThan(0);
        expect(logs[0]).toContain(
          "Waiting for ClickHouse at http://clickhouse:8123/ to accept connections",
        );
        expect(logs.join("\n")).not.toContain("s3cret");
      });
    });
  });

  describe("given ClickHouse refuses every connection", () => {
    describe("when the configured wait passes", () => {
      /** @scenario "A ClickHouse that never comes up fails after the wait" */
      it("fails in the preflight phase naming the server and the setting", async () => {
        const clock = fakeClock();
        const logs: string[] = [];

        const error = await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 60,
          ping: async () => {
            throw refused();
          },
          now: clock.now,
          sleep: clock.sleep,
          log: (message) => logs.push(message),
        }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(MigrationError);
        expect(error).toMatchObject({ phase: "preflight" });
        expect(error).toMatchObject({
          message: expect.stringContaining("http://clickhouse:8123/"),
        });
        expect(error).toMatchObject({
          message: expect.stringContaining("CLICKHOUSE_MIGRATE_WAIT_SECONDS"),
        });
        expect(clock.now()).toBe(60_000);
        // One line every ten seconds, not one per attempt.
        expect(logs).toHaveLength(6);
      });
    });
  });

  describe("given a ping that never answers", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    describe("when the configured wait passes", () => {
      /** @scenario "A ClickHouse that never answers fails at the wait" */
      it("abandons the ping and fails at the deadline", async () => {
        const outcome = waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 2,
          ping: () => new Promise<void>(() => undefined),
          log: () => undefined,
        }).catch((caught: unknown) => caught);

        await vi.advanceTimersByTimeAsync(2_000);
        const error = await outcome;

        expect(error).toBeInstanceOf(MigrationError);
        expect(error).toMatchObject({ message: expect.stringContaining("no answer within 2s") });
      });
    });

    describe("when the server answers the next attempt", () => {
      /** @scenario "A hung ping is abandoned and retried" */
      it("abandons the hung ping and succeeds on the retry", async () => {
        let attempts = 0;
        const outcome = waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 60,
          ping: () => {
            attempts += 1;
            return attempts === 1 ? new Promise<void>(() => undefined) : Promise.resolve();
          },
          log: () => undefined,
        });

        await vi.advanceTimersByTimeAsync(10_000);
        await outcome;

        expect(attempts).toBe(2);
      });
    });
  });

  describe("given ClickHouse answers with an authentication failure", () => {
    describe("when the server is checked", () => {
      /** @scenario "A server that answers with an error is not retried" */
      it("fails on the first attempt", async () => {
        const clock = fakeClock();
        let attempts = 0;

        const error = await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 180,
          ping: async () => {
            attempts += 1;
            throw Object.assign(
              new Error("default: Authentication failed: password is incorrect"),
              { code: "516", type: "AUTHENTICATION_FAILED" },
            );
          },
          now: clock.now,
          sleep: clock.sleep,
        }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(MigrationError);
        expect(attempts).toBe(1);
        expect(clock.sleeps).toHaveLength(0);
      });
    });
  });

  describe("given ClickHouse answers with too many simultaneous queries", () => {
    describe("when it takes the query after a few attempts", () => {
      /** @scenario "A busy ClickHouse is waited for with a growing backoff" */
      it("retries with a doubling backoff capped at ten seconds", async () => {
        const clock = fakeClock();
        const logs: string[] = [];
        let attempts = 0;

        await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 180,
          ping: async () => {
            attempts += 1;
            if (attempts < 6) throw tooManyQueries();
          },
          now: clock.now,
          sleep: clock.sleep,
          log: (message) => logs.push(message),
        });

        expect(attempts).toBe(6);
        expect(clock.sleeps).toEqual([2_000, 4_000, 8_000, 10_000, 10_000]);
        expect(logs[0]).toContain("to take queries");
      });
    });

    describe("when it stays busy past the configured wait", () => {
      /** @scenario "A ClickHouse that stays busy fails after the wait with a clear next step" */
      it("fails in the preflight phase naming the wait setting and the next step", async () => {
        const clock = fakeClock();

        const error = await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: 30,
          ping: async () => {
            throw tooManyQueries();
          },
          now: clock.now,
          sleep: clock.sleep,
          log: () => undefined,
        }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(MigrationError);
        expect((error as MigrationError).phase).toBe("preflight");
        expect((error as MigrationError).message).toContain("stayed too busy");
        expect((error as MigrationError).message).toContain("CLICKHOUSE_MIGRATE_WAIT_SECONDS");
        expect(clock.sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(30_000);
      });
    });
  });

  describe("given the wait is set to zero", () => {
    describe("when ClickHouse refuses the connection", () => {
      /** @scenario "A zero wait fails on the first refused connection" */
      it("fails on the first attempt", async () => {
        const clock = fakeClock();
        let attempts = 0;

        const error = await waitForClickHouseReady({
          displayUrl: redactUrl(SERVER_URL),
          waitSeconds: readClickHouseWaitSeconds("0"),
          ping: async () => {
            attempts += 1;
            throw refused();
          },
          now: clock.now,
          sleep: clock.sleep,
        }).catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(MigrationError);
        expect(attempts).toBe(1);
        expect(clock.sleeps).toHaveLength(0);
      });
    });
  });
});

describe("isConnectionError", () => {
  describe("when a dual-stack connect is refused on every address", () => {
    it("treats the AggregateError as a connection failure", () => {
      const error = new AggregateError([refused(), refused()], "");
      expect(isConnectionError(error)).toBe(true);
    });
  });

  describe("when the client's request times out", () => {
    it("treats it as a connection failure", () => {
      expect(isConnectionError(new Error("Timeout error."))).toBe(true);
    });
  });

  describe("when the server answered with an error", () => {
    it("does not treat it as a connection failure", () => {
      const error = Object.assign(new Error("Authentication failed"), {
        code: "516",
      });
      expect(isConnectionError(error)).toBe(false);
    });
  });
});

describe("readClickHouseWaitSeconds", () => {
  describe("when the variable is not set", () => {
    /** @scenario "An unset wait setting uses the default" */
    it("returns 180 seconds", () => {
      expect(readClickHouseWaitSeconds(undefined)).toBe(180);
      expect(DEFAULT_CLICKHOUSE_WAIT_SECONDS).toBe(180);
    });
  });

  describe("when the variable is not a non-negative number", () => {
    it("refuses it in the preflight phase", () => {
      expect(() => readClickHouseWaitSeconds("soon")).toThrow(MigrationError);
      expect(() => readClickHouseWaitSeconds("-5")).toThrow(MigrationError);
    });
  });
});

describe("redactUrl", () => {
  describe("when the credentials are in query params", () => {
    /** @scenario "Credentials in the ClickHouse URL never reach the log" */
    it("drops user and password params and keeps the rest", () => {
      const redacted = redactUrl(
        "http://clickhouse:8123/?user=default&Password=s3cret&database=langwatch",
      );
      expect(redacted).toBe("http://clickhouse:8123/?database=langwatch");
    });
  });

  describe("when the credentials are in the userinfo", () => {
    it("drops the user and password", () => {
      expect(redactUrl(SERVER_URL)).toBe("http://clickhouse:8123/");
    });
  });
});
