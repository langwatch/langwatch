/**
 * @vitest-environment node
 * The budgets a draft key's applicable-budget list may name for its caller: the list
 * `virtualKeys.applicableBudgets` answers for a draft passes through `openBudgets`, so a
 * manager drafting a key for another member is not shown that member's own budgets.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryGatewayUserDirectoryChannel } from "../../../../channels/memory/memory.gateway-user-directory.channel.ts";
import { MemoryGatewayRepositories } from "../../../../repositories/memory/memory.gateway.repositories.ts";
import type {
  GatewayPermissionScope,
  GatewayScopePermissions,
} from "../../../virtual-key/services/virtual-key-authorization.service.ts";
import { GatewayBudgetVisibilityService } from "../gateway-budget-visibility.service.ts";

const ORG_ID = "org_1";

/** Each caller's `virtualKeys:viewOtherPersonal` grant, and where it is bound. */
const GRANTS: Readonly<Record<string, GatewayPermissionScope["type"]>> = {
  usr_auditor: "org",
  usr_team_manager: "team",
};

/** Holds the permission only where it is bound: a team grant is not one at the organization. */
const permissions: GatewayScopePermissions = {
  sessionHolds: async ({ userId, scope }) => GRANTS[userId] === scope.type,
  apiKeyHolds: async () => false,
};

/** The budgets a draft for `usr_owner` on team_1 resolves to, as the drawer lists them. */
const DRAFT_BUDGETS = [
  { id: "bdg_org", scopeType: "ORGANIZATION", scopeId: ORG_ID },
  { id: "bdg_team", scopeType: "TEAM", scopeId: "team_1" },
  { id: "bdg_owner", scopeType: "PRINCIPAL", scopeId: "usr_owner" },
];

function visibility(): GatewayBudgetVisibilityService {
  const { budgets } = MemoryGatewayRepositories.create();
  return GatewayBudgetVisibilityService.create({
    permissions,
    users: MemoryGatewayUserDirectoryChannel.create(),
    budgets,
    // A draft's list reads no budget through the store.
    store: {} as never,
  });
}

async function draftBudgetsFor(userId: string): Promise<string[]> {
  const shown: readonly { id: string }[] = await visibility().openBudgets({
    organizationId: ORG_ID,
    reader: { kind: "member", userId },
    budgets: DRAFT_BUDGETS,
  });
  return shown.map(({ id }) => id);
}

describe("a draft key's applicable budgets, opened for the caller", () => {
  describe("given a manager whose grant is on one team, drafting a key for another member", () => {
    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("names none of that member's own budgets", async () => {
      expect(await draftBudgetsFor("usr_team_manager")).toEqual(["bdg_org", "bdg_team"]);
    });
  });

  describe("given the member the draft is for", () => {
    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("names their own budget beside the shared ones", async () => {
      expect(await draftBudgetsFor("usr_owner")).toEqual(["bdg_org", "bdg_team", "bdg_owner"]);
    });
  });

  describe("given a holder of virtualKeys:viewOtherPersonal at the organization", () => {
    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("names every budget", async () => {
      expect(await draftBudgetsFor("usr_auditor")).toEqual(["bdg_org", "bdg_team", "bdg_owner"]);
    });
  });
});
