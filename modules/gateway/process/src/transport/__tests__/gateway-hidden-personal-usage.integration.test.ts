/**
 * @vitest-environment node
 * Which keys and budgets analytics leaves out of the gateway spend datasets for each reader, and
 * whether other members' GROUP buckets go too, off the real control plane: keys feed request spend
 * and the ledger, budgets and GROUP buckets the ledger and the totals.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import type { GatewayBudget } from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

import { budgetScopedTo, gatewayFor } from "./support/gateway-budget-visibility.fixture.ts";

/** A budget under its own id, scoped as given. */
function budget({
  id,
  ...scope
}: { id: string } & Pick<GatewayBudget, "scopeType" | "scopeId">): GatewayBudget {
  return { ...budgetScopedTo(scope), id };
}

const ON_ORGANIZATION = budget({ id: "bdg_org", scopeType: "ORGANIZATION", scopeId: "org_1" });
const BUDGETS = [
  budget({ id: "bdg_shared_key", scopeType: "VIRTUAL_KEY", scopeId: "vk_shared" }),
  budget({ id: "bdg_project_key", scopeType: "VIRTUAL_KEY", scopeId: "vk_machine" }),
  budget({ id: "bdg_member", scopeType: "PRINCIPAL", scopeId: "usr_owner" }),
  budget({ id: "bdg_personal_key", scopeType: "VIRTUAL_KEY", scopeId: "vk_personal" }),
  budget({ id: "bdg_end_users", scopeType: "ATTRIBUTED_USER", scopeId: "vk_personal" }),
  budget({ id: "bdg_orphaned_key", scopeType: "VIRTUAL_KEY", scopeId: "vk_orphaned" }),
];

type Caller = Parameters<typeof gatewayFor>[0]["caller"];

async function hiddenFrom(caller: Caller) {
  const gateway = await gatewayFor({ caller, budget: ON_ORGANIZATION, others: BUDGETS });
  const hidden = await gateway.hiddenUsage();
  return { hidden, lookedUp: gateway.lookedUp(), lookups: gateway.lookups() };
}

/** What is hidden from `reader`, a person or not, off the same seeded control plane. */
async function hiddenFromReader(reader: Parameters<Gateway["hiddenUsage"]>[0]) {
  const gateway = await gatewayFor({
    caller: "usr_member",
    budget: ON_ORGANIZATION,
    others: BUDGETS,
  });
  return gateway.hiddenUsage(reader);
}

type Gateway = Awaited<ReturnType<typeof gatewayFor>>;

/** Every personal key and every budget on a member or a personal key, as no person sees them. */
const HIDDEN_FROM_NO_ONE = {
  seesOthers: false,
  virtualKeyIds: ["vk_orphaned", "vk_personal"],
  budgetIds: ["bdg_end_users", "bdg_member", "bdg_orphaned_key", "bdg_personal_key"],
};

const NOTHING_HIDDEN = { seesOthers: true, virtualKeyIds: [], budgetIds: [] };

describe("getHiddenPersonalUsage, what analytics leaves out of gateway spend", () => {
  describe("given another member", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves out the member's personal key and the key whose creator is gone, with their budgets", async () => {
      const { hidden } = await hiddenFrom("usr_member");

      expect(hidden).toEqual(HIDDEN_FROM_NO_ONE);
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("looks up every creator's account in one call", async () => {
      const { lookedUp, lookups } = await hiddenFrom("usr_member");

      expect(lookedUp).toEqual(["usr_admin", "usr_erased"]);
      expect(lookups).toBe(1);
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("keeps every shared key and shared budget in", async () => {
      const { hidden } = await hiddenFrom("usr_member");

      expect(hidden.virtualKeyIds).not.toContain("vk_shared");
      expect(hidden.virtualKeyIds).not.toContain("vk_machine");
      for (const shared of ["bdg_org", "bdg_shared_key", "bdg_project_key"]) {
        expect(hidden.budgetIds).not.toContain(shared);
      }
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("counts a permission held on one team only for nothing", async () => {
      const { hidden } = await hiddenFrom("usr_team_lead");

      expect(hidden).toEqual(HIDDEN_FROM_NO_ONE);
    });
  });

  describe("given the personal key's owner", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves out only the key whose creator is gone, the budget on it, and others' GROUP buckets", async () => {
      const { hidden } = await hiddenFrom("usr_owner");

      expect(hidden).toEqual({
        seesOthers: false,
        virtualKeyIds: ["vk_orphaned"],
        budgetIds: ["bdg_orphaned_key"],
      });
    });
  });

  describe("given an organization admin, or a member holding virtualKeys:viewOtherPersonal at the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves out another member's personal key and its budgets, as for any member", async () => {
      for (const caller of ["usr_admin", "usr_auditor"] as const) {
        const { hidden } = await hiddenFrom(caller);

        expect(hidden).toEqual(HIDDEN_FROM_NO_ONE);
      }
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("never asks virtualKeys:viewOtherPersonal", async () => {
      for (const caller of ["usr_admin", "usr_auditor"] as const) {
        const gateway = await gatewayFor({ caller, budget: ON_ORGANIZATION, others: BUDGETS });

        await gateway.hiddenUsage();

        expect(gateway.asked).toEqual([]);
      }
    });
  });

  describe("given the system reader", () => {
    /** @scenario "The system reader sees every key and budget and is asked no permission" */
    it("leaves nothing out, asks no permission and looks up no creator's account", async () => {
      const gateway = await gatewayFor({
        caller: "usr_member",
        budget: ON_ORGANIZATION,
        others: BUDGETS,
      });

      const hidden = await gateway.hiddenUsage({ kind: "system" });

      expect(hidden).toEqual(NOTHING_HIDDEN);
      expect(gateway.asked).toEqual([]);
      expect(gateway.lookedUp()).toEqual([]);
    });

    /** @scenario "The system reader sees every key and budget and is asked no permission" */
    it("opens every budget on one member or on a personal key, asking no permission", async () => {
      const gateway = await gatewayFor({
        caller: "usr_member",
        budget: ON_ORGANIZATION,
        others: BUDGETS,
      });

      for (const id of ["bdg_member", "bdg_personal_key", "bdg_end_users", "bdg_orphaned_key"]) {
        const detail = await gateway.openAs({ kind: "system" }, id);
        expect(detail.budget.id).toBe(id);
      }
      expect(gateway.asked).toEqual([]);
    });
  });

  describe("given a reader with no person behind it", () => {
    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("hides every personal key and budget from a project key", async () => {
      expect(await hiddenFromReader({ kind: "projectKey" })).toEqual(HIDDEN_FROM_NO_ONE);
    });

    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("hides every personal key and budget from an API key acting for no user", async () => {
      const reader = { kind: "apiKey", apiKeyId: "ak_service", userId: null } as const;

      expect(await hiddenFromReader(reader)).toEqual(HIDDEN_FROM_NO_ONE);
    });

    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("hides every personal key and budget from an API key acting for no user that holds the permission", async () => {
      const reader = { kind: "apiKey", apiKeyId: "ak_service_granted", userId: null } as const;

      expect(await hiddenFromReader(reader)).toEqual(HIDDEN_FROM_NO_ONE);
    });
  });

  describe("given a creator's account cannot be looked up", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("fails rather than leaving any key in", async () => {
      const gateway = await gatewayFor({
        caller: "usr_member",
        budget: ON_ORGANIZATION,
        others: BUDGETS,
        lookupOutage: new Error("user directory unavailable"),
      });

      await expect(gateway.hiddenUsage()).rejects.toThrow("user directory unavailable");
    });
  });
});
