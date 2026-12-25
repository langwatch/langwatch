/**
 * The two forms one identity's row policies are written in.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import {
  type AccessIdentity,
  renderIdentitiesUsersD,
  renderIdentityDdl,
} from "../access-model/access-identity.ts";

const identity: AccessIdentity = {
  user: { name: "reader", passwordSha256Hex: "00" },
  profile: { name: "reader_profile", settings: [] },
  grants: [],
  rowPolicies: [
    { name: "own", database: "app", table: "spans", predicate: "1" },
    {
      name: "hidden",
      database: "system",
      table: "query_log",
      predicate: "0",
      restrictive: true,
    },
  ],
};

describe("given an identity with one plain policy and one restrictive one", () => {
  /** @scenario "Only SQL can hold a policy that narrows every other one" */
  it("writes the restrictive one in SQL and refuses it in a config file", () => {
    const policies = renderIdentityDdl({ identity }).filter((sql) => sql.includes("ROW POLICY"));

    expect(policies).toEqual([
      "CREATE ROW POLICY OR REPLACE own ON app.spans\n  USING 1\n  TO reader",
      "CREATE ROW POLICY OR REPLACE hidden ON system.query_log\n  USING 0 AS RESTRICTIVE\n  TO reader",
    ]);
    expect(() =>
      renderIdentitiesUsersD({ identities: [identity], customSettingsPrefixes: [] }),
    ).toThrow("a config store cannot hold restrictive hidden");
  });
});
