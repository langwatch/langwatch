import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * @vitest-environment node
 * Suspension (ADR-209) revokes every virtual key of a sole-member organization through the same
 * path a single revoke takes: the change event every gateway reads, the audit row, the fact.
 */
import {
  type RecordVkLifecycleCommandData,
  recordVkLifecycleCommandDataSchema,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryGatewayRepositories } from "../../../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayGovernanceEventsService } from "../../../../services/gateway-governance-events.service.ts";
import {
  type GatewayPlatformProviders,
  GatewayScopeResolutionService,
} from "../../../../services/gateway-scope-resolution.service.ts";
import { VirtualKeyCryptoService } from "../virtual-key-crypto.service.ts";
import { VirtualKeyService } from "../virtual-key.service.ts";

const NOW = Temporal.Instant.from("2026-11-28T10:00:00Z");
const ORG = "org_suspended";
const OTHER_ORG = "org_other";
const OPERATOR = "user_operator";
const PROJECT_SCOPE = [{ scopeType: "PROJECT" as const, scopeId: "project_1" }];

function harness() {
  const recorded: RecordVkLifecycleCommandData[] = [];
  const projects = createApiFixture<ProjectApi>({
    listIdsByOrganization: async () => ["project_1"],
    resolveTraceDestination: async () => ({
      outcome: "resolved",
      project: { id: "project_1", teamId: "team_1", archivedAt: null, kind: "application" },
    }),
  });
  const governance = GatewayGovernanceEventsService.create({ projects, clock: () => NOW });
  governance.connect({
    recordVkLifecycle: {
      send: async (payload) => {
        recorded.push(recordVkLifecycleCommandDataSchema.parse(payload));
      },
    },
  });
  const repositories = MemoryGatewayRepositories.create();
  const virtualKeys = VirtualKeyService.create({
    transactions: repositories.transactions,
    keyBudgets: repositories.keyBudgets,
    scopeResolution: GatewayScopeResolutionService.create({
      repository: repositories.scopeResolution,
      platformProviders: createApiFixture<GatewayPlatformProviders>({}),
      projects,
    }),
    projects,
    repository: repositories.virtualKeys,
    changeEvents: repositories.changeEvents,
    auditLog: repositories.audit,
    crypto: VirtualKeyCryptoService.create({ pepper: "test-virtual-key-pepper" }),
    governanceSignals: governance,
    standing: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: true }),
    }),
    apiKeys: createApiFixture<ApiKeyApi>({ findById: async () => null }),
  });
  const mint = (organizationId: string, name: string, purpose?: "USER" | "LANGY") =>
    virtualKeys.create({
      organizationId,
      name,
      scopes: PROJECT_SCOPE,
      actorUserId: "user_owner",
      ...(purpose ? { purpose } : {}),
    });
  const revokedEvents = async (organizationId: string) =>
    (await repositories.changeEvents.since(organizationId, 0n)).events.filter(
      (event) => event.kind === "VK_REVOKED",
    );

  return { virtualKeys, repositories, mint, recorded, revokedEvents };
}

describe("VirtualKeyService.revokeOrganization", () => {
  describe("given an organization with live, already revoked and product-managed keys", () => {
    async function seeded() {
      const h = harness();
      const live = await h.mint(ORG, "live");
      const managed = await h.mint(ORG, "langy", "LANGY");
      const gone = await h.mint(ORG, "gone");
      await h.virtualKeys.revoke({
        id: gone.virtualKey.id,
        organizationId: ORG,
        actorUserId: OPERATOR,
      });
      const elsewhere = await h.mint(OTHER_ORG, "elsewhere");
      h.recorded.length = 0;
      return { ...h, live, managed, gone, elsewhere };
    }

    describe("when the organization's keys are revoked", () => {
      /** @scenario "A suspension revokes every live virtual key of the organization" */
      it("revokes each live key through the single revoke's path and counts only those", async () => {
        const { virtualKeys, repositories, live, managed, gone, recorded, revokedEvents } =
          await seeded();

        const answer = await virtualKeys.revokeOrganization({
          organizationId: ORG,
          actorUserId: OPERATOR,
        });

        expect(answer).toEqual({ revoked: 2 });
        for (const key of [live, managed]) {
          const row = await repositories.virtualKeys.findById({
            id: key.virtualKey.id,
            organizationId: ORG,
          });
          expect(row?.status).toBe("REVOKED");
        }
        expect(recorded.map(({ action }) => action)).toEqual(["revoked", "revoked"]);
        const revokedIds = (await revokedEvents(ORG)).map((event) => event.virtualKeyId);
        expect(revokedIds).toHaveLength(3);
        expect(revokedIds).toEqual(
          expect.arrayContaining([live.virtualKey.id, managed.virtualKey.id, gone.virtualKey.id]),
        );
      });

      /** @scenario "A suspension revokes every live virtual key of the organization" */
      it("leaves another organization's key live", async () => {
        const { virtualKeys, repositories, elsewhere } = await seeded();

        await virtualKeys.revokeOrganization({ organizationId: ORG, actorUserId: OPERATOR });

        const row = await repositories.virtualKeys.findById({
          id: elsewhere.virtualKey.id,
          organizationId: OTHER_ORG,
        });
        expect(row?.status).toBe("ACTIVE");
      });
    });

    describe("when the organization's keys are revoked a second time", () => {
      /** @scenario "Revoking an organization's virtual keys twice changes nothing more" */
      it("answers 0 and announces nothing more", async () => {
        const { virtualKeys, recorded, revokedEvents } = await seeded();
        await virtualKeys.revokeOrganization({ organizationId: ORG, actorUserId: OPERATOR });
        const eventsAfterFirst = (await revokedEvents(ORG)).length;

        const again = await virtualKeys.revokeOrganization({
          organizationId: ORG,
          actorUserId: OPERATOR,
        });

        expect(again).toEqual({ revoked: 0 });
        expect(recorded).toHaveLength(2);
        expect(await revokedEvents(ORG)).toHaveLength(eventsAfterFirst);
      });
    });
  });
});
