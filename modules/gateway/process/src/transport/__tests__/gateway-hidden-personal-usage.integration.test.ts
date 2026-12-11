/**
 * @vitest-environment node
 * Which keys and budgets analytics leaves out of the gateway spend datasets for each reader, off
 * the real control plane: keys feed gateway_request_spend and gateway_budget_ledger, budgets feed
 * gateway_budget_totals and gateway_budget_ledger.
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
  return { hidden: await gateway.hiddenUsage(), lookedUp: gateway.lookedUp() };
}

describe("getHiddenPersonalUsage, what analytics leaves out of gateway spend", () => {
  describe("given another member", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves out the member's personal key and the key whose creator is gone, with their budgets", async () => {
      const { hidden } = await hiddenFrom("usr_member");

      expect(hidden).toEqual({
        virtualKeyIds: ["vk_orphaned", "vk_personal"],
        budgetIds: ["bdg_end_users", "bdg_member", "bdg_orphaned_key", "bdg_personal_key"],
      });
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

      expect(hidden.virtualKeyIds).toEqual(["vk_orphaned", "vk_personal"]);
    });
  });

  describe("given the personal key's owner", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves out only the key whose creator is gone and the budget on it", async () => {
      const { hidden } = await hiddenFrom("usr_owner");

      expect(hidden).toEqual({ virtualKeyIds: ["vk_orphaned"], budgetIds: ["bdg_orphaned_key"] });
    });
  });

  describe("given a member holding virtualKeys:viewOtherPersonal at the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("leaves nothing out and looks up no creator's account", async () => {
      for (const caller of ["usr_auditor", "usr_admin"] as const) {
        const { hidden, lookedUp } = await hiddenFrom(caller);

        expect(hidden).toEqual({ virtualKeyIds: [], budgetIds: [] });
        expect(lookedUp).toEqual([]);
      }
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
