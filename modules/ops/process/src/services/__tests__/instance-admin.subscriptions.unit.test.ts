/**
 * An organization holds one live Stripe-backed plan; Cloud admin asks billing before it writes one.
 * @see ../../../../specs/admin.feature
 */
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { AdminOperationInput } from "@langwatch/ops-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstanceAdminRepository } from "../../repositories/memory/memory.instance-admin.repository.ts";
import { MemoryOpsStore } from "../../repositories/memory/memory.ops.store.ts";
import { InstanceAdminService } from "../instance-admin.service.ts";
import { AuditStub, noOperators } from "./support/admin-doubles.ts";
import { billingLivePlanRule, planSlotOf } from "./support/billing-live-plan-rule.ts";
import { TestUserApi } from "./support/test-user-api.ts";

function subscriptionWrite(
  method: "create" | "update" | "updateMany",
  params: AdminOperationInput["params"],
): AdminOperationInput {
  return { resource: "subscription", method, params, actorId: "olive", req: { headers: {} } };
}

const linked = (id: string, status: string, plan = "GROWTH_SEAT_EUR_MONTHLY") => ({
  id,
  organizationId: "org_acme",
  status,
  plan,
  stripeSubscriptionId: `${id}_stripe`,
});

type Seed = (data: Record<string, unknown>) => Promise<unknown>;

async function cloudAdmin({
  landsAfterCheck,
  applyGrowthRetention = vi.fn(async () => undefined),
}: {
  landsAfterCheck?: (seed: Seed) => Promise<void>;
  applyGrowthRetention?: (input: { organizationId: string }) => Promise<void>;
} = {}) {
  const store = MemoryOpsStore.create();
  const repository = MemoryInstanceAdminRepository.create({ store });
  const seed: Seed = (data) => repository.execute(subscriptionWrite("create", { data }));
  const audit = new AuditStub();
  const service = InstanceAdminService.create({
    operators: noOperators,
    repository,
    users: new TestUserApi(),
    accounts: {
      deactivateUser: () => Promise.reject(new Error("unreached")),
      changeUserEmail: () => Promise.reject(new Error("unreached")),
    },
    billing: billingLivePlanRule({
      rows: async () => [...(store.adminRows.get("subscription")?.values() ?? [])].map(planSlotOf),
      ...(landsAfterCheck ? { landsAfterCheck: () => landsAfterCheck(seed) } : {}),
    }),
    retention: createApiFixture<DataRetentionApi>({ applyGrowthRetention }),
    audit,
  });
  await seed(linked("sub_live", "ACTIVE"));
  await seed(linked("sub_tiered", "ACTIVE", "LAUNCH"));
  await seed(linked("sub_old", "CANCELLED"));
  await seed(linked("sub_pending", "PENDING"));
  const rowOf = async (id: string) =>
    (await repository.execute(subscriptionWrite("update", { id, data: {} }))).data as {
      status: string;
      maxMembers?: number;
    };
  return { service, audit, rowOf, store, seed, applyGrowthRetention };
}

describe("given an organization with a live seat plan linked to Stripe", () => {
  describe("when an operator creates another linked one for it as active", () => {
    /** @scenario "Cloud admin refuses a second live Stripe-backed plan for an organization" */
    it("refuses with ops_subscription_already_active naming the live one and writes nothing", async () => {
      const { service, audit } = await cloudAdmin();

      await expect(
        service.execute(
          subscriptionWrite("create", {
            data: {
              organizationId: "org_acme",
              status: "ACTIVE",
              plan: "ENTERPRISE",
              stripeSubscriptionId: "sub_new_stripe",
            },
          }),
        ),
      ).rejects.toMatchObject({
        code: "ops_subscription_already_active",
        meta: { organizationId: "org_acme", activeSubscriptionIds: ["sub_live"] },
      });
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe("when an operator reactivates the cancelled one or activates the pending one", () => {
    /** @scenario "Cloud admin refuses a second live Stripe-backed plan for an organization" */
    it.each(["sub_old", "sub_pending"])("refuses %s and leaves it as it was", async (id) => {
      const { service, rowOf } = await cloudAdmin();
      const before = (await rowOf(id)).status;

      await expect(
        service.execute(subscriptionWrite("update", { id, data: { status: "ACTIVE" } })),
      ).rejects.toMatchObject({
        code: "ops_subscription_already_active",
        meta: { organizationId: "org_acme", activeSubscriptionIds: ["sub_live"] },
      });
      expect((await rowOf(id)).status).toBe(before);
    });

    /** @scenario "Cloud admin refuses a second live Stripe-backed plan for an organization" */
    it("refuses a bulk activation too", async () => {
      const { service } = await cloudAdmin();

      await expect(
        service.execute(
          subscriptionWrite("updateMany", { ids: ["sub_pending"], data: { status: "ACTIVE" } }),
        ),
      ).rejects.toMatchObject({ code: "ops_subscription_already_active" });
    });
  });

  describe("when an operator writes a field the check reads as an operator object", () => {
    /** @scenario "Cloud admin refuses a second live Stripe-backed plan for an organization" */
    it.each([
      { id: "sub_live", data: { organizationId: "org_other", status: { set: "ACTIVE" } } },
      { id: "sub_pending", data: { organizationId: { set: "org_acme" }, status: "ACTIVE" } },
      { id: "sub_tiered", data: { plan: { set: "ENTERPRISE" } } },
      { id: "sub_pending", data: { stripeSubscriptionId: { set: "sub_x" } } },
    ])("refuses %o with validation_error and writes nothing", async ({ id, data }) => {
      const { service, rowOf } = await cloudAdmin();
      const before = await rowOf(id);

      await expect(
        service.execute(subscriptionWrite("update", { id, data })),
      ).rejects.toMatchObject({ code: "validation_error" });
      expect(await rowOf(id)).toEqual(before);
    });
  });

  describe("when an operator sends a bulk edit without explicit ids", () => {
    /** @scenario "A bulk subscription edit that names no rows is refused" */
    it.each([{}, { ids: [] }, { ids: "sub_pending" }, { where: { organizationId: "org_acme" } }])(
      "refuses %o as malformed and writes nothing",
      async (selector) => {
        const { service, rowOf } = await cloudAdmin();

        await expect(
          service.execute(
            subscriptionWrite("updateMany", { ...selector, data: { status: "ACTIVE" } }),
          ),
        ).rejects.toMatchObject({ code: "malformed_request", meta: { field: "ids" } });
        expect((await rowOf("sub_pending")).status).toBe("PENDING");
      },
    );
  });

  describe("when an operator edits the live one's limits", () => {
    /** @scenario "Cloud admin still edits an organization's live plan" */
    it("saves the edit", async () => {
      const { service } = await cloudAdmin();

      const { data } = await service.execute(
        subscriptionWrite("update", {
          id: "sub_live",
          data: { organizationId: "org_acme", status: "ACTIVE", maxMembers: 12 },
        }),
      );

      expect(data).toMatchObject({ id: "sub_live", status: "ACTIVE", maxMembers: 12 });
    });
  });

  describe("when an operator cancels the live one, then activates the pending one", () => {
    /** @scenario "Cloud admin still edits an organization's live plan" */
    it("saves both", async () => {
      const { service, rowOf } = await cloudAdmin();

      await service.execute(
        subscriptionWrite("update", { id: "sub_live", data: { status: "CANCELLED" } }),
      );
      await service.execute(
        subscriptionWrite("update", { id: "sub_pending", data: { status: "ACTIVE" } }),
      );

      expect((await rowOf("sub_pending")).status).toBe("ACTIVE");
      expect((await rowOf("sub_live")).status).toBe("CANCELLED");
    });
  });

  describe("when an operator edits the active tiered plan the seat plan replaces", () => {
    /** @scenario "Cloud admin edits the tiered plan while the seat plan replacing it is live" */
    it("saves the edit, as billing and the index allow both live", async () => {
      const { service, rowOf } = await cloudAdmin();

      await service.execute(
        subscriptionWrite("update", {
          id: "sub_tiered",
          data: { organizationId: "org_acme", status: "ACTIVE", maxMembers: 4 },
        }),
      );

      expect(await rowOf("sub_tiered")).toMatchObject({ status: "ACTIVE", maxMembers: 4 });
    });
  });
});

describe("given an organization whose Growth plan starts without a payment", () => {
  const pending = {
    id: "sub_manual",
    organizationId: "org_manual",
    status: "PENDING",
    plan: "GROWTH_SEAT_USD_ANNUAL",
  };

  describe("when an operator sets it active", () => {
    /** @scenario "Growth set active by hand keeps data as a paid start does" */
    it.each([
      ["an edit", "update", { id: pending.id, data: { status: "ACTIVE" } }],
      ["a bulk edit", "updateMany", { ids: [pending.id], data: { status: "ACTIVE" } }],
      ["a create", "create", { data: { ...pending, id: "sub_new", status: "ACTIVE" } }],
    ] as const)("asks data-retention once on %s", async (_case, method, params) => {
      const { service, seed, applyGrowthRetention } = await cloudAdmin();
      await seed(pending);

      await service.execute(subscriptionWrite(method, { ...params }));

      expect(applyGrowthRetention).toHaveBeenCalledExactlyOnceWith({
        organizationId: "org_manual",
      });
    });

    /** @scenario "Growth stays inactive when its retention cannot be saved" */
    it("leaves it pending when the retention cannot be saved", async () => {
      const { service, seed, rowOf } = await cloudAdmin({
        applyGrowthRetention: () =>
          Promise.reject(
            Object.assign(new Error("retention store down"), { code: "retention_store_down" }),
          ),
      });
      await seed(pending);

      await expect(
        service.execute(
          subscriptionWrite("update", { id: pending.id, data: { status: "ACTIVE" } }),
        ),
      ).rejects.toMatchObject({ code: "retention_store_down" });
      expect((await rowOf(pending.id)).status).toBe("PENDING");
    });
  });

  describe("when an operator's write does not name the organization plainly", () => {
    /** @scenario "A subscription write that hides its organization is refused" */
    it.each([
      ["create", { data: { status: "ACTIVE", plan: pending.plan } }],
      [
        "create",
        {
          data: {
            status: "ACTIVE",
            plan: pending.plan,
            organization: { connect: { id: "org_manual" } },
          },
        },
      ],
      [
        "update",
        {
          id: pending.id,
          data: { status: "ACTIVE", organization: { connect: { id: "org_other" } } },
        },
      ],
    ] as const)("refuses the %s %o and sets no retention", async (method, params) => {
      const { service, seed, rowOf, audit, applyGrowthRetention } = await cloudAdmin();
      await seed(pending);

      await expect(service.execute(subscriptionWrite(method, { ...params }))).rejects.toMatchObject(
        { code: "validation_error" },
      );
      expect(applyGrowthRetention).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
      expect((await rowOf(pending.id)).status).toBe("PENDING");
    });
  });

  describe("when an operator makes any other edit", () => {
    /** @scenario "Other subscription edits by hand set no retention" */
    it.each([
      ["the limits of a live Growth plan", "sub_live", { status: "ACTIVE", maxMembers: 9 }],
      ["the billing period of a live Growth plan", "sub_live", { plan: "GROWTH_SEAT_EUR_ANNUAL" }],
      ["a cancellation", "sub_live", { status: "CANCELLED" }],
      ["a pending plan's limits", pending.id, { maxMembers: 9 }],
      ["another plan set active", pending.id, { plan: "ENTERPRISE", status: "ACTIVE" }],
      ["the retired Growth plan set active", pending.id, { plan: "GROWTH", status: "ACTIVE" }],
      ["a row that does not exist", "sub_none", { plan: pending.plan, status: "ACTIVE" }],
    ])("asks nothing for %s", async (_case, id, data) => {
      const { service, seed, applyGrowthRetention } = await cloudAdmin();
      await seed(pending);

      await service.execute(subscriptionWrite("update", { id, data }));

      expect(applyGrowthRetention).not.toHaveBeenCalled();
    });
  });
});

describe("given an organization whose linked plan lands between the check and the write", () => {
  describe("when an operator creates a second linked active plan for it", () => {
    /** @scenario "The database refuses a second linked live plan the Cloud admin check missed" */
    it("refuses with ops_subscription_already_active naming the plan that landed", async () => {
      const world = await cloudAdmin({
        landsAfterCheck: async (seed) => {
          await seed({ ...linked("sub_raced", "ACTIVE"), organizationId: "org_other" });
        },
      });

      await expect(
        world.service.execute(
          subscriptionWrite("create", {
            data: { ...linked("sub_second", "ACTIVE"), organizationId: "org_other" },
          }),
        ),
      ).rejects.toMatchObject({
        code: "ops_subscription_already_active",
        meta: { organizationId: "org_other", activeSubscriptionIds: ["sub_raced"] },
      });
      expect(world.store.adminRows.get("subscription")?.has("sub_second")).toBe(false);
    });
  });
});
