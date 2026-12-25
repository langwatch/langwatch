/**
 * Which failed reads a retry can clear: only the known passing ones, never a guess.
 * @see specs/lwql/isolation.feature
 */
import {
  ClickHouseUnavailableError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import { Prisma } from "@langwatch/prisma-client/generated";
import { PrivateDataplaneUnavailableError } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import { isPassingReadFailure } from "../lwql-passing-failure.rules.ts";

const routeVariableMissing = new PrivateDataplaneUnavailableError({
  organizationId: "org-1",
  kind: "clickhouse",
  variable: "CLICKHOUSE_URL__org-1",
  problem: "missing",
});

const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

/** ioredis 5's own class (errors/MaxRetriesPerRequestError.js), named after itself as it is. */
class MaxRetriesPerRequestError extends Error {
  constructor(maxRetriesPerRequest: number) {
    super(
      `Reached the max retries per request limit (which is ${maxRetriesPerRequest}). ` +
        `Refer to "maxRetriesPerRequest" option for details.`,
    );
    this.name = "MaxRetriesPerRequestError";
  }
}

/** Prisma's refusals for a database it cannot reach, as its client raises them. */
const databaseUnreachable = new Prisma.PrismaClientInitializationError(
  "Can't reach database server at `db:5432`",
  "test",
  "P1001",
);
const poolTimedOut = new Prisma.PrismaClientKnownRequestError(
  "Timed out fetching a new connection from the connection pool.",
  { code: "P2024", clientVersion: "test" },
);
const uniqueViolation = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
  code: "P2002",
  clientVersion: "test",
});

/** A proxy's answer when nothing behind it answered, as the driver reports it. */
const withStatus = (field: "statusCode" | "status", value: number) =>
  Object.assign(new Error(`Request failed with status ${value}`), { [field]: value });

describe("isPassingReadFailure", () => {
  describe("when the read failed for a reason a retry can clear", () => {
    /** @scenario "A gate read that a retry can clear is refused as passing" */
    it.each([
      ["a refused connection", withCode("connect ECONNREFUSED 10.0.0.1:6379", "ECONNREFUSED")],
      ["a dropped connection", withCode("socket hang up", "ECONNRESET")],
      ["a host name that did not resolve", withCode("getaddrinfo ENOTFOUND ch", "ENOTFOUND")],
      [
        "a dropped connection under a wrapping error",
        new Error("read failed", { cause: withCode("connect ECONNREFUSED", "ECONNREFUSED") }),
      ],
      ["ioredis's closed connection", new Error("Connection is closed.")],
      ["ioredis's command timeout", new Error("Command timed out")],
      [
        "ioredis sending while it reconnects with the offline queue off",
        new Error("Stream isn't writeable and enableOfflineQueue options is false"),
      ],
      ["ioredis giving up on a request while it reconnects", new MaxRetriesPerRequestError(20)],
      [
        "ioredis's cluster with no startup node answering",
        new Error("None of startup nodes is available"),
      ],
      [
        "ioredis's cluster read that ran out of redirections",
        new Error("Too many Cluster redirections. Last error: Error: Connection is closed."),
      ],
      [
        "ioredis's cluster read that ran out of redirections while the cluster is down",
        new Error(
          "Too many Cluster redirections. Last error: ReplyError: CLUSTERDOWN The cluster is down",
        ),
      ],
      [
        "ioredis's cluster read that ran out of redirections while a failover moves its slot",
        new Error(
          "Too many Cluster redirections. Last error: ReplyError: MOVED 1234 10.0.0.5:6379",
        ),
      ],
      [
        "ioredis's cluster that is not ready with the offline queue off",
        new Error("Cluster isn't ready and enableOfflineQueue options is false"),
      ],
      ["a database Prisma cannot reach", databaseUnreachable],
      ["a Prisma connection pool that timed out", poolTimedOut],
      ["the driver's timeout", new Error("Timeout error.")],
      ["a proxy's 502 as statusCode", withStatus("statusCode", 502)],
      ["a proxy's 503 as status", withStatus("status", 503)],
      ["a ClickHouse outage", new ClickHouseUnavailableError()],
      ["a refusal marked retryable", new LangWatchQLUnavailableError({ retryable: true })],
      [
        "an unreachable pushed server",
        new LangWatchQLUnavailableError({ reasons: [new ClickHouseUnavailableError()] }),
      ],
    ])("answers yes for %s", (_case, error) => {
      expect(isPassingReadFailure(error)).toBe(true);
    });
  });

  describe("when the read failed for a lasting or unknown reason", () => {
    /** @scenario "A gate read that fails for a lasting reason is not refused as passing" */
    it.each([
      ["a missing private route variable", routeVariableMissing],
      [
        "ioredis's cluster read that ran out of redirections on a full node",
        new Error(
          "Too many Cluster redirections. Last error: ReplyError: OOM command not allowed " +
            "when used memory > 'maxmemory'.",
        ),
      ],
      ["a Prisma refusal of the statement itself", uniqueViolation],
      ["a 500 from behind the proxy", withStatus("statusCode", 500)],
      ["a lasting unavailable refusal", new LangWatchQLUnavailableError()],
      ["an unrecognised error", new Error("tenant has no known organisation")],
      ["a thrown non-error", "boom"],
    ])("answers no for %s", (_case, error) => {
      expect(isPassingReadFailure(error)).toBe(false);
    });
  });
});
