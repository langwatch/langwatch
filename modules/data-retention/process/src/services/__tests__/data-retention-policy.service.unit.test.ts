/**
 * The write gates the settings page is bounded by: who may write a scope, what a plan may
 * persist, and who may switch retention off entirely.
 */
import { describe, expect, it } from "vitest";

import {
  createDataRetentionTestAuthz,
  createDataRetentionTestEntitlement,
} from "../../app/__tests__/data-retention.fixture.ts";
import {
  type DataRetentionDirectoryReader,
  type RetentionOrganizationDirectory,
  type RetentionProjectLineage,
} from "../../app/data-retention.app.ts";
import { DataRetentionPolicyService } from "../data-retention-policy.service.ts";
import { RetentionPermissionsService } from "../retention-permissions.service.ts";
import { RetentionPlanService } from "../retention-plan.service.ts";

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

const FREE = { free: true, type: "FREE" };
const LAUNCH = { free: false, type: "LAUNCH" };
const GROWTH = { free: false, type: "GROWTH_SEAT_USD_ANNUAL" };
const ENTERPRISE = { free: false, type: "ENTERPRISE" };

function policy(options: {
  organizationId?: string | null;
  allow?: boolean;
  plan?: Readonly<{ free: boolean; type: string }>;
  isSaas?: boolean;
  admin?: boolean;
}) {
  return DataRetentionPolicyService.create({
    directory: new StubDirectory(
      "organizationId" in options ? (options.organizationId ?? null) : "org_1",
    ),
    permissions: RetentionPermissionsService.create({
      authz: createDataRetentionTestAuthz(options.allow ?? true, options.admin ?? false),
    }),
    plans: RetentionPlanService.create({
      entitlement: createDataRetentionTestEntitlement(options.plan ?? ENTERPRISE),
      isSaas: options.isSaas ?? true,
    }),
  });
}

describe("given a plan-gated write", () => {
  describe("when the organization is on a free plan", () => {
    /** @scenario "A retention rule saved on a free plan is refused by name" */
    it("refuses by name", async () => {
      await expect(
        policy({ plan: FREE }).assertPlanForProject({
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
  const write = (retentionDays: number) =>
    policy({ plan: ENTERPRISE }).assertWriteAllowed({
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

  /** @scenario "A paid cloud plan below Enterprise keeps data for at most one year" */
  it("caps a paid cloud plan below Enterprise at one year, and not a self-hosted one", async () => {
    const launch = (isSaas: boolean, retentionDays: number) =>
      policy({ plan: LAUNCH, isSaas }).assertWriteAllowed({
        actor: ACTOR,
        organizationId: "org_1",
        retentionDays,
        through: "scope",
      });

    await expect(launch(true, 7)).resolves.toBeUndefined();
    await expect(launch(true, 371)).resolves.toBeUndefined();
    await expect(launch(true, 378)).rejects.toMatchObject({
      code: "data_retention_length_above_plan_maximum",
      httpStatus: 403,
    });
    await expect(launch(false, 1827)).resolves.toBeUndefined();
  });

  it("caps a billed Growth length at one year on the billing write too", async () => {
    const growth = (retentionDays: number) =>
      policy({ plan: GROWTH }).assertWriteAllowed({
        actor: ACTOR,
        organizationId: "org_1",
        retentionDays,
        through: "billing",
      });

    await expect(growth(371)).resolves.toBeUndefined();
    await expect(growth(1827)).rejects.toMatchObject({
      code: "data_retention_length_above_plan_maximum",
    });
  });

  it("still refuses a free plan by name", async () => {
    await expect(
      policy({ plan: FREE }).assertWriteAllowed({
        actor: ACTOR,
        organizationId: "org_1",
        retentionDays: 7,
        through: "scope",
      }),
    ).rejects.toMatchObject({ code: "data_retention_not_on_plan", httpStatus: 403 });
  });

  it("sends a custom length above 90 days on a plan that bills storage through billing", async () => {
    await expect(
      policy({ plan: GROWTH }).assertWriteAllowed({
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

  it("reports the plan's billing and ceiling for the settings page", async () => {
    await expect(
      policy({ plan: GROWTH }).planLimits({ organizationId: "org_1", actor: ACTOR }),
    ).resolves.toEqual({ storageBilled: true, maxRetentionDays: 371 });
    await expect(
      policy({ plan: ENTERPRISE }).planLimits({ organizationId: "org_1", actor: ACTOR }),
    ).resolves.toEqual({ storageBilled: false, maxRetentionDays: 65534 });
  });

  it("reports false on a free plan and true otherwise", async () => {
    await expect(
      policy({ plan: FREE }).canConfigureRetention({
        organizationId: "org_1",
        actor: ACTOR,
      }),
    ).resolves.toBe(false);
    await expect(
      policy({}).canConfigureRetention({ organizationId: "org_1", actor: ACTOR }),
    ).resolves.toBe(true);
  });
});
