/**
 * The managed server's PostgreSQL login: tried before it is written, and proven on every replica
 * before a table reads through it. The server is a stub that answers per attempt.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type {
  LwqlPostgresLoginReading,
  SkippedProvisioningStatement,
} from "../../../../repositories/langwatch-ql-provisioning.repository.ts";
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
const ROLE = "lwql_org_0123";
const PROVEN = { kind: "read", replicas: 3, members: 3 } as const;
const BUSY = { kind: "busy", cause: new Error("too many connections for role") } as const;
/** One replica still reads through the login the server held before. */
const LATE = { kind: "read", replicas: 3, members: 2 } as const;

/** Each answer of a kind in turn, the last one from then on; an Error is thrown. */
type Answers = readonly (LwqlPostgresLoginReading | Error)[];

/** A server that answers each read by how the login was named, and records what it is sent. */
function serverAnswering({
  credentials = [PROVEN],
  collection = [PROVEN],
  skipped = [],
}: {
  credentials?: Answers;
  collection?: Answers;
  /** The statements the server's own configuration kept it from running. */
  skipped?: SkippedProvisioningStatement[];
} = {}) {
  const calls: string[] = [];
  const statements: string[] = [];
  const members: (string | undefined)[] = [];
  const repository = createApiFixture<ManagedPostgresLoginTarget["repository"]>({
    readPostgresLogin: async ({ source, member }) => {
      const kind = "collection" in source ? "collection" : "credentials";
      const answers = kind === "collection" ? collection : credentials;
      const asked = calls.filter((call) => call === kind).length;
      calls.push(kind);
      members.push(member);
      const answer = answers[Math.min(asked, answers.length - 1)] ?? PROVEN;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    runStatements: async (input) => {
      calls.push("write");
      statements.push(...input.statements);
      return { skipped };
    },
  });
  const target = { repository, collection: "lwql_postgres_acme", role: ROLE, cluster: "default" };
  return { calls, statements, members, target };
}

/** On a clock that only its own pauses move. */
function service() {
  let clock = 0;
  return LangWatchQLManagedPostgresLoginService.create({
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  });
}

describe("given a managed server and a PostgreSQL login to give it", () => {
  describe("when PostgreSQL refuses the login", () => {
    /** @scenario "A PostgreSQL login is tried on every replica before it replaces the one in use" */
    it("stops as refused after one attempt and writes nothing", async () => {
      const refused = new Error("password authentication failed");
      const { calls, target } = serverAnswering({ credentials: [refused] });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "refused",
        collection: "lwql_postgres_acme",
        cause: refused,
      });
      expect(calls).toEqual(["credentials"]);
    });

    /** @scenario "A PostgreSQL login without the role of its server is refused" */
    it("stops as roleless when the login works and is no member of the role", async () => {
      const { calls, members, target } = serverAnswering({
        credentials: [{ kind: "read", replicas: 3, members: 0 }],
      });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "roleless",
        role: ROLE,
      });
      expect([calls, members]).toEqual([["credentials"], [LOGIN.user]]);
    });
  });

  describe("when every connection of the login is in use", () => {
    /** @scenario "A PostgreSQL login that is busy for a moment is tried again" */
    it("tries again and accepts it", async () => {
      const { calls, target } = serverAnswering({ credentials: [BUSY, PROVEN] });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).resolves.toBeUndefined();
      expect(calls).toEqual(["credentials", "credentials"]);
    });

    /** @scenario "A PostgreSQL login that is busy for a moment is tried again" */
    it("stops as refused once 20 seconds are over", async () => {
      const { calls, target } = serverAnswering({ credentials: [BUSY] });

      await expect(service().assertAccepted({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "refused",
        cause: BUSY.cause,
      });
      expect(calls).toHaveLength(81);
    });
  });

  describe("when a replica takes the login late", () => {
    /** @scenario "The PostgreSQL tables wait until every replica reads through the login" */
    it("writes the login once and returns when every replica reads through it", async () => {
      const missing = new Error("There is no named collection");
      const { calls, statements, target } = serverAnswering({
        collection: [missing, LATE, PROVEN],
      });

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
      const { target } = serverAnswering({ collection: [LATE] });

      await expect(service().install({ ...target, login: LOGIN })).rejects.toMatchObject({
        gap: "unproven",
        cause: { message: "2 of 3 replicas read as a member" },
      });
    });
  });
});

describe("given a managed server whose configuration defines the collection itself", () => {
  /** @scenario "A PostgreSQL login that the server does not take is never reported as set" */
  it("stops as unwritten, although the login it holds still works", async () => {
    const skipped = [{ index: 2, code: 671, kind: "ALTER NAMED COLLECTION" }];
    const { calls, target } = serverAnswering({ skipped });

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
      const missing = new Error("There is no named collection");
      const { statements, target } = serverAnswering({ collection: [missing] });

      await expect(service().assertAccepted({ ...target, login: undefined })).rejects.toMatchObject(
        { gap: "absent" },
      );
      expect(statements).toEqual([]);
    });
  });

  describe("when the server holds a login that works", () => {
    /** @scenario "A managed server without a PostgreSQL login is refused before anything is written" */
    it("keeps it and writes nothing over it", async () => {
      const { calls, target } = serverAnswering();

      await service().assertAccepted({ ...target, login: undefined });
      await service().install({ ...target, login: undefined });

      expect(calls).toEqual(["collection"]);
    });
  });
});
