/**
 * The company-name check through `OrganizationModule.create` over the memory registry
 * (ADR-223 decision 8): renaming a company screens the new name on the `company` door.
 * @see specs/auth/sign-up-screening.feature
 */
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreenedCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../../eventing/sign-up-screening.events.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-1";
const ADMIN = { id: "user-admin" };

/** An organization named "Northwind Traders", its admin, and sign-ups watched. */
async function application() {
  const permissions = TestAuthzApi.create({
    people: [{ id: ADMIN.id, name: "Ana", email: "ana@acme.test" }],
  });
  const memory = MemoryOrganizationDatabase.create();
  const base = organizationModuleSetup({
    permissions,
    memory,
    users: createApiFixture<UserApi>(
      {
        findById: async () =>
          createApiFixture<UserProfile>({ email: "ana@acme.test", name: "Ana" }, "UserProfile"),
      },
      "UserApi",
    ),
    entitlement: createApiFixture<EntitlementApi>(
      { getActivePlan: async () => createApiFixture<Plan>({ free: true }, "Plan") },
      "EntitlementApi",
    ),
  });
  const setup = {
    ...base,
    config: { ...base.config, signUp: { ...base.config.signUp, screening: "watch" as const } },
  };
  await setup.repositories.membership(permissions).createAndAssign({
    userId: ADMIN.id,
    orgId: ORGANIZATION_ID,
    orgName: "Northwind Traders",
    orgSlug: "northwind",
    teamId: "team-1",
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });
  const app = await OrganizationModule.create(setup);
  const screened: RecordSignUpScreenedCommandData[] = [];
  app.connectSignUpScreening({
    recordSignUpScreened: createApiFixture<EventingCommandSender<RecordSignUpScreenedCommandData>>(
      {
        send: async (data) => {
          screened.push(data);
        },
      },
      "recordSignUpScreened",
    ),
    acceptSignUpScreening: createApiFixture<
      EventingCommandSender<AcceptSignUpScreeningCommandData>
    >({}, "acceptSignUpScreening"),
    recordSignUpScreeningSwitchedOff: createApiFixture<
      EventingCommandSender<RecordSignUpScreeningSwitchedOffCommandData>
    >({}, "recordSignUpScreeningSwitchedOff"),
  });
  const companyNames = () =>
    setup.repositories.signUpAttempts.findRecentCompanyNames({
      since: nowInstant().subtract({ hours: 1 }),
      before: nowInstant().add({ hours: 1 }),
      limit: 10,
    });
  return { app, screened, companyNames };
}

describe("given an organization whose admin renames it", () => {
  describe("when the name changes", () => {
    /** @scenario "Renaming a company runs the same check" */
    it("screens the new name on the company door, as the admin", async () => {
      const { app, screened, companyNames } = await application();

      await app.updateSettings({ organizationId: ORGANIZATION_ID, name: "acme1003" }, ADMIN);

      await expect(companyNames()).resolves.toEqual(["acme1003"]);
      expect(screened).toEqual([expect.objectContaining({ door: "company" })]);
      expect(JSON.stringify(screened)).not.toContain("acme1003");
    });
  });

  describe("when the name stays", () => {
    /** @scenario "Renaming a company runs the same check" */
    it("asks nothing", async () => {
      const { app, screened, companyNames } = await application();

      await app.updateSettings(
        { organizationId: ORGANIZATION_ID, name: "Northwind Traders", presenceEnabled: true },
        ADMIN,
      );

      await expect(companyNames()).resolves.toEqual([]);
      expect(screened).toHaveLength(0);
    });
  });
});
