/**
 * @vitest-environment node
 * The Billing events page (`gatewaySpendEvents.list`) over the real control plane: another
 * member's personal key, and a key whose creator's account is gone, are left out of the rows and
 * the key names, while the key's owner and an organization admin see them.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { describe, expect, it } from "vitest";

import { gatewayFor } from "./support/gateway-budget-visibility.fixture.ts";

describe("gatewaySpendEvents.list, kept to what its reader may see", () => {
  describe("given another member", () => {
    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("does not get the personal key's events or its name", async () => {
      const gateway = await gatewayFor({ caller: "usr_member" });

      const page = await gateway.spendEvents();

      expect(page.rowKeys).toEqual(["vk_machine", "vk_shared"]);
      expect(page.namedKeys).toEqual(["vk_machine", "vk_shared"]);
    });

    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("counts a permission held on one team only for nothing", async () => {
      const gateway = await gatewayFor({ caller: "usr_team_lead" });

      const page = await gateway.spendEvents();

      expect(page.rowKeys).toEqual(["vk_machine", "vk_shared"]);
    });
  });

  describe("given the personal key's owner", () => {
    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("gets their own key's events beside the shared ones", async () => {
      const gateway = await gatewayFor({ caller: "usr_owner" });

      const page = await gateway.spendEvents();

      expect(page.rowKeys).toEqual(["vk_machine", "vk_personal", "vk_shared"]);
      expect(page.namedKeys).toEqual(["vk_machine", "vk_personal", "vk_shared"]);
    });
  });

  describe("given an organization admin", () => {
    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("gets every key's events", async () => {
      const gateway = await gatewayFor({ caller: "usr_admin" });

      const page = await gateway.spendEvents();

      expect(page.rowKeys).toEqual(["vk_machine", "vk_orphaned", "vk_personal", "vk_shared"]);
    });
  });
});
