import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * @vitest-environment node
 * Suspension (ADR-209) revokes a person's virtual keys in a shared organization (the ones they
 * created or that are attributed to them) through the same path a single revoke takes.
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
const ORG = "org_shared";
const OTHER_ORG = "org_not_named";
const SAM = "user_sam";
const MEMBER = "user_member";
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
  const mint = (input: {
    organizationId: string;
    name: string;
    actorUserId: string;
    principalUserId?: string;
  }) =>
    virtualKeys.create({
      organizationId: input.organizationId,
      name: input.name,
      scopes: PROJECT_SCOPE,
      actorUserId: input.actorUserId,
      ...(input.principalUserId ? { principalUserId: input.principalUserId } : {}),
    });
  const revokedEvents = async (organizationId: string) =>
    (await repositories.changeEvents.since(organizationId, 0n)).events.filter(
      (event) => event.kind === "VK_REVOKED",
    );

  return { virtualKeys, repositories, mint, recorded, revokedEvents };
}

describe("VirtualKeyService.revokeOfUser", () => {
  describe("given a shared organization with Sam's keys, another member's key and a revoked one", () => {
    async function seeded() {
      const h = harness();
      const created = await h.mint({ organizationId: ORG, name: "created", actorUserId: SAM });
      const attributed = await h.mint({
        organizationId: ORG,
        name: "attributed",
        actorUserId: MEMBER,
        principalUserId: SAM,
      });
      const others = await h.mint({ organizationId: ORG, name: "others", actorUserId: MEMBER });
      const gone = await h.mint({ organizationId: ORG, name: "gone", actorUserId: SAM });
      await h.virtualKeys.revoke({
        id: gone.virtualKey.id,
        organizationId: ORG,
        actorUserId: OPERATOR,
      });
      const elsewhere = await h.mint({
        organizationId: OTHER_ORG,
        name: "elsewhere",
        actorUserId: SAM,
      });
      h.recorded.length = 0;
      return { ...h, created, attributed, others, gone, elsewhere };
    }

    describe("when Sam's keys in that organization are revoked", () => {
      /** @scenario "A suspension revokes the person's virtual keys in a shared organization" */
      it("revokes the key Sam created and the key attributed to Sam, and counts 2", async () => {
        const { virtualKeys, repositories, created, attributed, gone, recorded, revokedEvents } =
          await seeded();

        const answer = await virtualKeys.revokeOfUser({
          organizationIds: [ORG],
          userId: SAM,
          actorUserId: OPERATOR,
        });

        expect(answer).toEqual({ revoked: 2 });
        for (const key of [created, attributed]) {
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
          expect.arrayContaining([
            created.virtualKey.id,
            attributed.virtualKey.id,
            gone.virtualKey.id,
          ]),
        );
      });

      /** @scenario "A suspension revokes the person's virtual keys in a shared organization" */
      it("leaves the other member's key live", async () => {
        const { virtualKeys, repositories, others } = await seeded();

        await virtualKeys.revokeOfUser({
          organizationIds: [ORG],
          userId: SAM,
          actorUserId: OPERATOR,
        });

        const row = await repositories.virtualKeys.findById({
          id: others.virtualKey.id,
          organizationId: ORG,
        });
        expect(row?.status).toBe("ACTIVE");
      });

      /** @scenario "A suspension revokes the person's virtual keys in a shared organization" */
      it("leaves Sam's key in an organization not named live", async () => {
        const { virtualKeys, repositories, elsewhere } = await seeded();

        await virtualKeys.revokeOfUser({
          organizationIds: [ORG],
          userId: SAM,
          actorUserId: OPERATOR,
        });

        const row = await repositories.virtualKeys.findById({
          id: elsewhere.virtualKey.id,
          organizationId: OTHER_ORG,
        });
        expect(row?.status).toBe("ACTIVE");
      });
    });

    describe("when Sam's keys are revoked a second time", () => {
      /** @scenario "Revoking a person's virtual keys twice changes nothing more" */
      it("answers 0 and announces nothing more", async () => {
        const { virtualKeys, recorded, revokedEvents } = await seeded();
        const input = { organizationIds: [ORG], userId: SAM, actorUserId: OPERATOR };
        await virtualKeys.revokeOfUser(input);
        const eventsAfterFirst = (await revokedEvents(ORG)).length;

        const again = await virtualKeys.revokeOfUser(input);

        expect(again).toEqual({ revoked: 0 });
        expect(recorded).toHaveLength(2);
        expect(await revokedEvents(ORG)).toHaveLength(eventsAfterFirst);
      });
    });
  });

  describe("given Sam's chat minted the project's Langy key in a shared organization", () => {
    describe("when Sam's keys in that organization are revoked", () => {
      /** @scenario "A suspension in a shared organization leaves product-managed keys live" */
      it("leaves the Langy key live and counts nothing", async () => {
        const { virtualKeys, repositories } = harness();
        const langy = await virtualKeys.create({
          organizationId: ORG,
          name: "Langy",
          scopes: PROJECT_SCOPE,
          actorUserId: SAM,
          principalUserId: null,
          purpose: "LANGY",
        });

        const answer = await virtualKeys.revokeOfUser({
          organizationIds: [ORG],
          userId: SAM,
          actorUserId: OPERATOR,
        });

        expect(answer).toEqual({ revoked: 0 });
        const row = await repositories.virtualKeys.findById({
          id: langy.virtualKey.id,
          organizationId: ORG,
        });
        expect(row?.status).toBe("ACTIVE");
      });
    });
  });
});
