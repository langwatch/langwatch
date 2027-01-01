/**
 * What the staged server of one organization is provisioned with, out of an environment that names
 * other organizations too.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import { sharedLwqlPlanOf, stagedTargetInputsOf } from "../lwql-provision-plan.task.ts";

const LOGIN = "postgresql://placed:placed-secret@pg.invalid:5432/langwatch";
const SOURCE = {
  CLICKHOUSE_URL: "http://shared.invalid:8123/langwatch",
  DATABASE_URL: "postgresql://made:up@postgres.invalid:5432/langwatch",
  API_KEY_PEPPER: "lwql-staged-inputs-test-pepper",
  "LWQL_PRIVATE_KEY_MAP__acme__org-moving": "postgres",
  "LWQL_PRIVATE_KEY_MAP__other__org-other": "pushed",
  LWQL_PRIVATE_KEY_MAP__other__: "pushed",
  "LWQL_PRIVATE_POSTGRES_URL__acme__org-moving": LOGIN,
  "LWQL_PRIVATE_POSTGRES_URL__other__org-other": LOGIN,
  LWQL_PRIVATE_POSTGRES_URL__other__: LOGIN,
};

describe("given an environment that names the organization on the move and another one", () => {
  /** @scenario "The move of one organization reports no other organization's variables" */
  it("keeps the variables of the one on the move alone", () => {
    const shared = sharedLwqlPlanOf({ source: SOURCE });
    if (shared.kind !== "plan") throw new Error(`the shared plan is ${shared.kind}`);

    const inputs = stagedTargetInputsOf({
      source: SOURCE,
      plan: shared.plan,
      organizationId: "org-moving",
    });

    expect([...inputs.keyMapModes.modes]).toEqual([["org-moving", "postgres"]]);
    expect([...inputs.postgresLogins.byOrganization.keys()]).toEqual(["org-moving"]);
    expect([inputs.keyMapModes.ignored, inputs.postgresLogins.ignored]).toEqual([[], []]);
  });
});
