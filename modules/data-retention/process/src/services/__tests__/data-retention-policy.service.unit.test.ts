/**
 * The write gates the settings page is bounded by: who may write a scope, what a plan may
 * persist, and who may switch retention off entirely.
 */
import { describe, expect, it } from "vitest";

import { createDataRetentionTestAuthz } from "../../app/__tests__/data-retention.fixture.ts";
import {
  type DataRetentionDirectoryReader,
  type RetentionOrganizationDirectory,
  type RetentionProjectLineage,
} from "../../app/data-retention.app.ts";
import { DataRetentionPolicyService } from "../data-retention-policy.service.ts";
import { RetentionPermissionsService } from "../retention-permissions.service.ts";
import type { DataRetentionPlan, RetentionPlanService } from "../retention-plan.service.ts";

const ACTOR = { userId: "user_alice", email: "alice@example.com" };

class StubDirectory implements DataRetentionDirectoryReader {
  constructor(private readonly organizationId: string | null) {}
  async findProjectLineage(): Promise<RetentionProjectLineage | null> {
    return {
      projectId: "proj_a",
      name: "A",
      teamId: "team_1",
      organizationId: this.organizationId,
      organizationName: "Acme",
    };
  }
  async findOrganizationDirectory(): Promise<RetentionOrganizationDirectory> {
    return { teams: [], projects: [] };
  }
  async findScopeProjects(): Promise<readonly { id: string; teamId: string }[]> {
    return [];
  }
  async findOrganizationCreatedAt(): ReturnType<
    DataRetentionDirectoryReader["findOrganizationCreatedAt"]
  > {
    return [];
  }
}

class StubPlans implements Pick<RetentionPlanService, "getPlan"> {
  constructor(private readonly plan: DataRetentionPlan) {}
  async getPlan(): Promise<DataRetentionPlan> {
    return this.plan;
  }
}

function policy(options: {
  organizationId?: string | null;
  allow?: boolean;
  plan?: DataRetentionPlan;
  admin?: boolean;
}) {
  return DataRetentionPolicyService.create({
    directory: new StubDirectory(
      "organizationId" in options ? (options.organizationId ?? null) : "org_1",
    ),
    permissions: RetentionPermissionsService.create({
      authz: createDataRetentionTestAuthz(options.allow ?? true, options.admin ?? false),
    }),
    plans: new StubPlans(options.plan ?? { free: false, billsStorage: false }),
  });
}

describe("given a plan-gated write", () => {
  describe("when the organization is on a free plan", () => {
    /** @scenario "A retention rule saved on a free plan is refused by name" */
    it("refuses by name", async () => {
      await expect(
        policy({ plan: { free: true, billsStorage: false } }).assertPlanForProject({
          actor: ACTOR,
          projectId: "proj_a",
        }),
      ).rejects.toMatchObject({ code: "data_retention_not_on_plan", httpStatus: 403 });
    });
  });

  describe("when the project no longer sits in an organization", () => {
    /** @scenario "A retention rule saved from a project with no organization is refused by name" */
    it("refuses by name rather than gating on a plan it cannot resolve", async () => {
      await expect(
        policy({ organizationId: null }).assertPlanForProject({
          actor: ACTOR,
          projectId: "proj_a",
        }),
      ).rejects.toMatchObject({ code: "project_not_found", httpStatus: 404 });
    });
  });
});

describe("given a value a paid plan may persist", () => {
  const paid = { free: false, billsStorage: false };
  const write = (retentionDays: number) =>
    policy({ plan: paid }).assertWriteAllowed({
      actor: ACTOR,
      organizationId: "org_1",
      retentionDays,
      through: "scope",
    });

  /**
   * @scenario "Any paid plan may save any whole-week length from one week up"
   * @scenario "A paid organization can save a retention as short as one week"
   * @scenario "A paid organization can save a custom retention"
   */
  it("allows one week, two weeks and any custom whole-week length", async () => {
    for (const days of [7, 14, 21, 35, 42, 98, 1827]) {
      await expect(write(days)).resolves.toBeUndefined();
    }
  });

  it("still refuses a free plan by name", async () => {
    await expect(
      policy({ plan: { free: true, billsStorage: false } }).assertWriteAllowed({
        actor: ACTOR,
        organizationId: "org_1",
        retentionDays: 7,
        through: "scope",
      }),
    ).rejects.toMatchObject({ code: "data_retention_not_on_plan", httpStatus: 403 });
  });

  it("sends a custom length above 90 days on a plan that bills storage through billing", async () => {
    await expect(
      policy({ plan: { free: false, billsStorage: true } }).assertWriteAllowed({
        actor: ACTOR,
        organizationId: "org_1",
        retentionDays: 98,
        through: "scope",
      }),
    ).rejects.toMatchObject({ code: "data_retention_billed_through_billing" });
  });
});

describe("given a request to disable retention entirely", () => {
  describe("when the caller is not a platform administrator", () => {
    /**
     * @scenario "A request to keep data forever is refused by name"
     * @scenario "Keep-forever stays a platform-admin capability on every plan"
     * @scenario "An organization admin who is not a platform admin cannot disable retention"
     */
    it("refuses by name", async () => {
      await expect(
        policy({ admin: false }).assertCanDisableRetention({ actor: ACTOR }),
      ).rejects.toMatchObject({ code: "data_retention_disable_forbidden" });
    });
  });

  describe("when the caller is one", () => {
    /** @scenario "A platform admin can disable retention for a scope" */
    it("allows it", async () => {
      await expect(
        policy({ admin: true }).assertCanDisableRetention({ actor: ACTOR }),
      ).resolves.toBeUndefined();
    });
  });
});

describe("given the read side's configurable flag", () => {
  it("reports false for a project with no organization", async () => {
    await expect(
      policy({}).canConfigureRetention({ organizationId: null, actor: ACTOR }),
    ).resolves.toBe(false);
  });

  it("reports false on a free plan and true otherwise", async () => {
    await expect(
      policy({ plan: { free: true, billsStorage: false } }).canConfigureRetention({
        organizationId: "org_1",
        actor: ACTOR,
      }),
    ).resolves.toBe(false);
    await expect(
      policy({}).canConfigureRetention({ organizationId: "org_1", actor: ACTOR }),
    ).resolves.toBe(true);
  });
});
