/**
 * @vitest-environment node
 * A local HTTP server stands in for a managed ClickHouse whose replicas lag or whose reads fail.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MANAGED_APP_WRITE_RIGHTS, provisionManagedAppUser } from "../managed-server.app-user.ts";

/** Which holder lacks its rights on the database, as the replica that is asked says. */
type Lacking = "user" | "role" | undefined;

function refuse({ response, code }: { response: ServerResponse; code: number }): void {
  response.writeHead(500, { "x-clickhouse-exception-code": String(code) });
  response.end(`Code: ${code}. DB::Exception: refused. (REFUSED)`);
}

/** Answers `code` to the first call, then `next`, or a success where no `next` is given. */
function refuseOnce({ code, next }: { code: number; next?: number }) {
  const codes = [code];
  return (response: ServerResponse): void => {
    const now = codes.pop() ?? next;
    if (now === undefined) response.end();
    else refuse({ response, code: now });
  };
}

describe("given a managed server that has the app's user", () => {
  let server: Server;
  let urls: { adminUrl: string; appUrl: string };
  let sent: string[];
  let lacking: Lacking;
  let hasEveryRight: boolean;
  let onStatement: (query: string, response: ServerResponse) => void;
  let onRead: (query: string, response: ServerResponse) => void;

  /** The rows of `system.grants`, without those of the holder that lacks them. */
  function grantsNow(): object[] {
    const right = (isRole: boolean, name: string) => ({
      isRole,
      right: name,
      database: "langwatch",
      table: null,
      isGrantable: false,
    });
    return [
      ...(lacking === "user" ? [] : [right(false, "SELECT")]),
      ...(hasEveryRight ? [{ ...right(false, "ALL"), database: null }] : []),
      ...(lacking === "role" ? [] : MANAGED_APP_WRITE_RIGHTS.map((name) => right(true, name))),
    ];
  }

  function stateAnswer(query: string): object[] | undefined {
    if (query.includes("AS hasUser")) return [{ hasUser: true, hasRole: true, signIns: 1 }];
    if (query.includes("FROM system.grants")) return grantsNow();
    if (query.includes("FROM system.role_grants")) {
      return [{ isRole: false, name: "app_write", isDefault: true, isGrantable: false }];
    }
    return query.startsWith("SHOW GRANTS") ? [] : undefined;
  }

  beforeEach(async () => {
    sent = [];
    lacking = "role";
    hasEveryRight = false;
    onStatement = (_query, response) => response.end();
    onRead = (_query, response) => response.end();
    server = createServer(async (request, response) => {
      const query = await text(request);
      const rows = stateAnswer(query);
      if (rows) return response.end(rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
      if (query.startsWith("SELECT 1")) return onRead(query, response);
      sent.push(query);
      return onStatement(query, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port was bound.");
    const at = `127.0.0.1:${address.port}/langwatch`;
    urls = { adminUrl: `http://admin:pw@${at}`, appUrl: `http://app:pw@${at}` };
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** @scenario "The app's user is brought back to its rights" */
  it("sends a statement once and waits until every replica has it", async () => {
    onStatement = (_query, response) => {
      setTimeout(() => (lacking = undefined), 1_200);
      response.end();
    };

    await expect(provisionManagedAppUser(urls)).resolves.toEqual({ statements: 1 });

    expect(sent).toEqual([expect.stringMatching(/^GRANT INSERT, .* TO app_write$/)]);
  });

  /** @scenario "The app's user is brought back to its rights" */
  it("keeps the system reads in the statement that takes a right to everything away", async () => {
    lacking = undefined;
    hasEveryRight = true;
    onStatement = (_query, response) => {
      hasEveryRight = false;
      response.end();
    };

    await expect(provisionManagedAppUser(urls)).resolves.toEqual({ statements: 1 });

    expect(sent).toEqual([
      "GRANT SELECT ON langwatch.*, SELECT ON system.disks, SELECT ON system.mutations, " +
        "SELECT ON system.parts, SELECT ON system.parts_columns, SELECT ON system.replicas, " +
        "SELECT ON system.server_settings, SELECT ON system.storage_policies TO app " +
        "WITH REPLACE OPTION",
    ]);
  });

  /** @scenario "The app's user is brought back to its rights" */
  it("stops by the user's name when each correction brings another one", async () => {
    onStatement = (_query, response) => {
      lacking = lacking === "role" ? "user" : "role";
      response.end();
    };

    await expect(provisionManagedAppUser(urls)).rejects.toThrow(
      'user "app" of a managed ClickHouse server still lacks or exceeds its rights after 3',
    );
  });

  /** @scenario "A system table the administrator may not give does not stop the upgrade" */
  it("stops where the server refuses a system table for another reason than a right", async () => {
    lacking = undefined;
    onRead = (query, response) =>
      query.includes("system.") ? refuse({ response, code: 497 }) : response.end();
    onStatement = (_query, response) => refuse({ response, code: 202 });

    await expect(
      provisionManagedAppUser({ ...urls, busy: { busyWaitMs: 0 } }),
    ).rejects.toMatchObject({ code: "202" });
  });

  /** @scenario "A system table the administrator may not give does not stop the upgrade" */
  it("gives the one system table the server refuses, and counts it", async () => {
    lacking = undefined;
    onRead = (query, response) =>
      query.includes("system.disks") ? refuse({ response, code: 497 }) : response.end();

    const appUrl = urls.appUrl.replace("app:pw", "%61pp:pw");
    await expect(provisionManagedAppUser({ ...urls, appUrl })).resolves.toEqual({ statements: 1 });
    expect(sent).toEqual(["GRANT SELECT ON system.disks TO app"]);
  });

  /** @scenario "An administrator that does not fit the route is refused" */
  it.each([
    ["user", "app:pw", "app%2Dtwo:pw"],
    ["database", "/langwatch", "/lang-watch"],
  ])("puts no %s that needs quotes in a statement", async (name, plain, odd) => {
    const appUrl = urls.appUrl.replace(plain, odd);

    await expect(provisionManagedAppUser({ ...urls, appUrl })).rejects.toThrow(
      `${name} must match`,
    );
    expect(sent).toEqual([]);
  });

  /** @scenario "A new password does not stop the running app" */
  it("adds no password where a busy server refuses the read after the sign-in", async () => {
    lacking = undefined;
    onRead = (_query, response) => refuse({ response, code: 202 });

    await expect(provisionManagedAppUser({ ...urls, busy: { busyWaitMs: 0 } })).resolves.toEqual({
      statements: 0,
    });
    expect(sent).toEqual([]);
  });

  /** @scenario "The upgrade's ClickHouse statements wait out a server with every query slot taken" */
  it("gives a system read that a busy server first refuses to test and to grant", async () => {
    lacking = undefined;
    const readDisks = refuseOnce({ code: 202, next: 497 });
    const giveDisks = refuseOnce({ code: 202 });
    onRead = (query, response) =>
      query.includes("system.disks") ? readDisks(response) : void response.end();
    onStatement = (_query, response) => giveDisks(response);

    const busy = { wait: async () => undefined };
    await expect(provisionManagedAppUser({ ...urls, busy })).resolves.toEqual({ statements: 1 });
    expect(sent).toEqual(Array(2).fill("GRANT SELECT ON system.disks TO app"));
  });

  /** @scenario "A new password does not stop the running app" */
  it("does not take a sign-in that was cut off for an accepted password", async () => {
    lacking = undefined;
    onRead = (_query, response) => response.destroy();

    await expect(provisionManagedAppUser(urls)).rejects.toThrow(/socket hang up|ECONNRESET/);
    expect(sent).toEqual([]);
  });
});
