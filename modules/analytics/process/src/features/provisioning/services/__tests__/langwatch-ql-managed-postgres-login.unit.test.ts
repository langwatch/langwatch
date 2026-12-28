/**
 * The managed server's PostgreSQL login: tried before it is written, and proven on every replica
 * before a table reads through it. The server is a stub that answers per attempt.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { SkippedProvisioningStatement } from "../../../../repositories/langwatch-ql-provisioning.repository.ts";
import {
  LangWatchQLManagedPostgresLoginService,
  type ManagedPostgresLoginTarget,
} from "../langwatch-ql-managed-postgres-login.service.ts";

const LOGIN = {
  host: "db.invalid",
  port: 5432,
  database: "langwatch",
  user: "placed",
  password: "placed-secret",
};
const REFUSED = "too many connections for role";

/** A server that refuses the first `refusals` reads of each kind, and records what it is sent. */
function serverRefusing({
  credentials = 0,
  collection = 0,
  skipped = [],
}: {
  credentials?: number;
  collection?: number;
  /** The statements the server's own configuration kept it from running. */
  skipped?: SkippedProvisioningStatement[];
} = {}) {
  const calls: string[] = [];
  const statements: string[] = [];
  const answer = (kind: string, refusals: number) => async () => {
    calls.push(kind);
    if (calls.filter((call) => call === kind).length <= refusals) throw new Error(REFUSED);
  };
  const repository = createApiFixture<ManagedPostgresLoginTarget["repository"]>({
    probePostgresCredentials: answer("credentials", credentials),
    probePostgresCollection: answer("collection", collection),
    runStatements: async (input) => {
      calls.push("write");
      statements.push(...input.statements);
      return { skipped };
    },
  });
  const target = { repository, collection: "lwql_postgres_acme", cluster: "default" };
  return { calls, statements, target };
}

const service = () => LangWatchQLManagedPostgresLoginService.create({ sleep: async () => {} });

describe("given a managed server and a PostgreSQL login to give it", () => {
  describe("when PostgreSQL refuses the login on every attempt", () => {
    /** @scenario "A PostgreSQL login is tried on every replica before it replaces the one in use" */
    it("stops as refused and writes nothing", async () => {
      const { calls, target } = serverRefusing({ credentials: Infinity });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "refused",
        collection: "lwql_postgres_acme",
        cause: { message: REFUSED },
      });
      expect(new Set(calls)).toEqual(new Set(["credentials"]));
    });
  });

  describe("when PostgreSQL refuses the login once", () => {
    /** @scenario "A PostgreSQL login that is busy for a moment is tried again" */
    it("tries again and accepts it", async () => {
      const { calls, target } = serverRefusing({ credentials: 1 });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).resolves.toBeUndefined();
      expect(calls).toEqual(["credentials", "credentials"]);
    });
  });

  describe("when a replica takes the login late", () => {
    /** @scenario "The PostgreSQL tables wait until every replica reads through the login" */
    it("writes the login once and returns when every replica reads through it", async () => {
      const { calls, statements, target } = serverRefusing({ collection: 2 });

      await service().install({ ...target, login: LOGIN });

      expect(calls).toEqual(["write", "collection", "collection", "collection"]);
      expect(statements).toHaveLength(2);
      expect(statements[0]).toMatch(
        /^CREATE NAMED COLLECTION IF NOT EXISTS lwql_postgres_acme AS /,
      );
      expect(statements[1]).toMatch(/^ALTER NAMED COLLECTION lwql_postgres_acme SET /);
    });

    /** @scenario "The PostgreSQL tables wait until every replica reads through the login" */
    it("stops as unproven when it never does, so no table is written after it", async () => {
      const { target } = serverRefusing({ collection: Infinity });

      await expect(service().install({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "unproven",
      });
    });
  });
});

describe("given a managed server whose configuration defines the collection itself", () => {
  /** @scenario "A PostgreSQL login that the server does not take is never reported as set" */
  it("stops as unwritten, although the login it holds still works", async () => {
    const skipped = [{ index: 2, code: 671, kind: "ALTER NAMED COLLECTION" }];
    const { calls, target } = serverRefusing({ skipped });

    await expect(service().install({ ...target, login: LOGIN })).rejects.toMatchObject({
      gap: "unwritten",
      collection: "lwql_postgres_acme",
    });
    expect(calls).toEqual(["write"]);
  });
});

describe("given a managed server and no PostgreSQL login in its variable", () => {
  describe("when the server holds none either", () => {
    /** @scenario "A managed server without a PostgreSQL login is refused before anything is written" */
    it("stops as absent and writes nothing", async () => {
      const { statements, target } = serverRefusing({ collection: Infinity });

      await expect(service().assertAccepted({ ...target, login: undefined })).rejects.toMatchObject(
        { gap: "absent" },
      );
      expect(statements).toEqual([]);
    });
  });

  describe("when the server holds a login that works", () => {
    /** @scenario "A managed server without a PostgreSQL login is refused before anything is written" */
    it("keeps it and writes nothing over it", async () => {
      const { calls, target } = serverRefusing();

      await service().assertAccepted({ ...target, login: undefined });
      await service().install({ ...target, login: undefined });

      expect(calls).toEqual(["collection", "collection"]);
    });
  });
});
