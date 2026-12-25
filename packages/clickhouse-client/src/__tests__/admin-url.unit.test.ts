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
  ])("refuses it by the variable's name when %s", (_reason, input) => {
    const refusal = refusalOf(input);

    expect(refusal).toBeInstanceOf(AdminRouteUnusableError);
    expect(refusal).toMatchObject({ message: expect.stringContaining(VARIABLE) });
    expect(refusal).toMatchObject({ message: expect.not.stringMatching(/secret|elsewhere/) });
  });
});
