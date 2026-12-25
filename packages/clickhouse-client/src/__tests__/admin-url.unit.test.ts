/**
 * Which user a task signs in as on an organization's own server.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import { administeredRouteOf, AdminRouteUnusableError } from "../adminUrl.ts";

const ROUTE = "https://app:app-secret@managed:443/langwatch";
const ADMIN = "https://admin:admin-secret@managed:443/langwatch";
const VARIABLE = "CLICKHOUSE_ADMIN_URL__acme__org_1";
const MANAGED = { CLICKHOUSE_SERVER_KIND__acme__org_1: "managed" };

const refusalOf = ({
  route = ROUTE,
  env,
}: {
  route?: string;
  env: Record<string, string>;
}): unknown => {
  try {
    return administeredRouteOf({ organizationId: "org_1", route, env });
  } catch (error) {
    return error;
  }
};

describe("given a managed server with an administrator", () => {
  /** @scenario "Tasks sign in to a managed server as its administrator" */
  it("answers the administrator's URL and keeps the app's beside it", () => {
    const env = { ...MANAGED, [VARIABLE]: ADMIN };

    expect(administeredRouteOf({ organizationId: "org_1", route: ROUTE, env })).toEqual({
      url: ADMIN,
      appUrl: ROUTE,
    });
  });
});

describe("given no administrator for the organization", () => {
  /** @scenario "Without an administrator every task signs in with the route" */
  it("answers the route as it is, whatever the server's kind", () => {
    const other = { CLICKHOUSE_ADMIN_URL__acme__org_9: ADMIN };

    for (const env of [{}, MANAGED, other]) {
      expect(administeredRouteOf({ organizationId: "org_1", route: ROUTE, env })).toEqual({
        url: ROUTE,
      });
    }
  });
});

describe("given an administrator that does not fit the route", () => {
  /** @scenario "An administrator that does not fit the route is refused" */
  it.each([
    ["the server is not declared managed", { env: { [VARIABLE]: ADMIN } }],
    ["the value is not a URL", { env: { ...MANAGED, [VARIABLE]: "admin-secret" } }],
    [
      "it names another host",
      { env: { ...MANAGED, [VARIABLE]: ADMIN.replace("managed", "elsewhere") } },
    ],
    [
      "it names another database",
      { env: { ...MANAGED, [VARIABLE]: ADMIN.replace("/langwatch", "/default") } },
    ],
    ["it names the app's own user", { env: { ...MANAGED, [VARIABLE]: ROUTE } }],
    [
      "the route has no password",
      { route: "https://app@managed:443/langwatch", env: { ...MANAGED, [VARIABLE]: ADMIN } },
    ],
    [
      "both sign in as the default user, one without naming it",
      {
        route: "https://default:app-secret@managed:443/langwatch",
        env: { ...MANAGED, [VARIABLE]: "https://:admin-secret@managed:443/langwatch" },
      },
    ],
    [
      "a URL is not https",
      { env: { ...MANAGED, [VARIABLE]: ADMIN.replace("https", "http").replace("443", "80") } },
    ],
    [
      "the database's name would need quotes in a statement",
      {
        route: ROUTE.replace("/langwatch", "/lang-watch"),
        env: { ...MANAGED, [VARIABLE]: ADMIN.replace("/langwatch", "/lang-watch") },
      },
    ],
    [
      "the route has no user",
      {
        route: "https://:app-secret@managed:443/langwatch",
        env: { ...MANAGED, [VARIABLE]: ADMIN },
      },
    ],
    [
      "the route is not https",
      {
        route: "http://app:app-secret@managed:8443/langwatch",
        env: { ...MANAGED, [VARIABLE]: ADMIN.replace(":443", ":8443") },
      },
    ],
    [
      "the user's name would need quotes in a statement",
      {
        route: "https://app%20one:app-secret@managed:443/langwatch",
        env: { ...MANAGED, [VARIABLE]: ADMIN },
      },
    ],
  ])("refuses it by the variable's name when %s", (_reason, input) => {
    const refusal = refusalOf(input);

    expect(refusal).toBeInstanceOf(AdminRouteUnusableError);
    expect(refusal).toMatchObject({ message: expect.stringContaining(VARIABLE) });
    expect(refusal).toMatchObject({ message: expect.not.stringMatching(/secret|elsewhere/) });
  });
});

describe("given two organizations on one managed server", () => {
  const other = ({ user, database = "other" }: { user: string; database?: string }) => ({
    ...MANAGED,
    [VARIABLE]: ADMIN,
    CLICKHOUSE_URL__acme__org_1: ROUTE,
    CLICKHOUSE_URL__beta__org_2: `https://${user}:app-secret@managed/${database}`,
  });

  /** @scenario "Two organizations cannot share one user of a managed server" */
  it.each(["CLICKHOUSE_URL__", "CLICKHOUSE_STAGED_URL__", "CLICKHOUSE_RETIRED_URL__"])(
    "refuses one user for two databases by both variables, the other a %s route",
    (prefix) => {
      const env = {
        ...MANAGED,
        [VARIABLE]: ADMIN,
        CLICKHOUSE_URL__acme__org_1: ROUTE,
        [`${prefix}beta__org_2`]: "https://app:other-secret@managed/other",
      };

      const refusal = refusalOf({ env });

      expect(refusal).toBeInstanceOf(AdminRouteUnusableError);
      expect(refusal).toMatchObject({
        message: expect.stringContaining(`CLICKHOUSE_URL__acme__org_1 and ${prefix}beta__org_2`),
      });
      expect(refusal).toMatchObject({ message: expect.not.stringMatching(/secret/) });
    },
  );

  /** @scenario "Two organizations cannot share one user of a managed server" */
  it.each([
    [
      "another database, the same password",
      { CLICKHOUSE_URL__beta__org_2: ROUTE.replace("/langwatch", "/other") },
    ],
    [
      "the same database, another password",
      { CLICKHOUSE_URL__beta__org_2: ROUTE.replace("app-secret", "other-secret") },
    ],
    [
      "another port of the host",
      { CLICKHOUSE_URL__beta__org_2: "https://app:app-secret@managed:8443/other" },
    ],
    [
      "another organization's administrator",
      { CLICKHOUSE_ADMIN_URL__beta__org_2: "https://app:other-secret@managed/other" },
    ],
    [
      "the shared server's own URL",
      { CLICKHOUSE_URL: "http://app:app-secret@managed:8123/shared" },
    ],
  ])("refuses one user beside %s", (_reason, other) => {
    const env = { ...MANAGED, [VARIABLE]: ADMIN, CLICKHOUSE_URL__acme__org_1: ROUTE, ...other };

    expect(refusalOf({ env })).toMatchObject({
      message: expect.stringContaining(
        `CLICKHOUSE_URL__acme__org_1 and ${Object.keys(other).join("")}`,
      ),
    });
  });

  /** @scenario "Two organizations cannot share one user of a managed server" */
  it("accepts a user each, and one user for the same database", () => {
    for (const env of [other({ user: "app_two" }), other({ user: "app", database: "langwatch" })]) {
      expect(refusalOf({ env })).toEqual({ url: ADMIN, appUrl: ROUTE });
    }
  });

  /** @scenario "Two organizations cannot share one user of a managed server" */
  it.each([
    [
      "a route to another server",
      { CLICKHOUSE_URL__beta__org_2: "https://app:other-secret@elsewhere/other" },
    ],
    ["a route that is not a URL", { CLICKHOUSE_URL__beta__org_2: "other" }],
    ["a variable that is no route", { SOME_URL: "https://app:other-secret@managed/other" }],
  ])("accepts its user beside %s", (_reason, beside) => {
    const env = { ...MANAGED, [VARIABLE]: ADMIN, CLICKHOUSE_URL__acme__org_1: ROUTE, ...beside };

    expect(refusalOf({ env })).toEqual({ url: ADMIN, appUrl: ROUTE });
  });
});
