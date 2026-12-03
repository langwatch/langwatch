/**
 * The one standing question credentials ask (ADR-210), over the memory twin of authz's standing
 * table and memberships. Spec: modules/authz/specs/credential-standing.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzUserStandingRepository } from "../../repositories/memory/memory.authz-user-standing.repository.ts";
import { AuthzUserStandingService } from "../authz-user-standing.service.ts";

const ORGANIZATION_ID = "organization-1";
const AT = Temporal.Instant.fromEpochMilliseconds(1_000);

function harness() {
  const memory = AuthzMemoryStore.create();
  const standings = MemoryAuthzUserStandingRepository.create({ memory });
  const service = AuthzUserStandingService.create({
    standings,
    platformOperators: { revokeErased: async () => void 0 },
  });
  const join = ({
    userId,
    disabled = false,
    organizationId = ORGANIZATION_ID,
  }: {
    userId: string;
    disabled?: boolean;
    organizationId?: string;
  }) =>
    memory.memberships.set(memory.membershipKey(organizationId, userId), {
      role: "ADMIN",
      disabled,
      membershipStamp: `stamp-${userId}`,
      pendingSsoGrantId: null,
      createdAt: AT,
    });

  return { service, standings, join };
}

describe("the standing a credential is held to", () => {
  describe("when another organisation's id starts with this one's", () => {
    /** @scenario An organisation where nobody stands is suspended */
    it("reads only this organisation's members", async () => {
      const { service, join } = harness();
      join({ userId: "bob", disabled: true });
      join({ userId: "alice", organizationId: `${ORGANIZATION_ID}:child` });

      await expect(
        service.getStanding({ organizationId: ORGANIZATION_ID, userId: null }),
      ).resolves.toEqual({ person: true, organization: false });
    });
  });

  describe("when the person is an enabled member with no standing record", () => {
    /** @scenario A person in standing keeps their credentials working */
    it("answers the person and the organisation in standing", async () => {
      const { service, join } = harness();
      join({ userId: "alice" });

      await expect(
        service.getStanding({ organizationId: ORGANIZATION_ID, userId: "alice" }),
      ).resolves.toEqual({ person: true, organization: true });
    });
  });

  describe("when the person is deactivated", () => {
    /** @scenario A deactivated, erased or disabled person is out of standing */
    it("answers the person out of standing, and the organisation with them", async () => {
      const { service, standings, join } = harness();
      join({ userId: "alice" });
      await standings.recordDeactivated({ userId: "alice", at: AT });

      await expect(
        service.getStanding({ organizationId: ORGANIZATION_ID, userId: "alice" }),
      ).resolves.toEqual({ person: false, organization: false });
    });
  });

  describe("when the person is erased", () => {
    /** @scenario A deactivated, erased or disabled person is out of standing */
    it("answers the person out of standing", async () => {
      const { service, standings, join } = harness();
      join({ userId: "alice" });
      await standings.recordErased({ userId: "alice", at: AT });

      const standing = await service.getStanding({
        organizationId: ORGANIZATION_ID,
        userId: "alice",
      });

      expect(standing.person).toBe(false);
    });
  });

  describe("when the person's membership is disabled", () => {
    /** @scenario A deactivated, erased or disabled person is out of standing */
    it("answers the person out of standing while another member keeps the organisation", async () => {
      const { service, join } = harness();
      join({ userId: "alice", disabled: true });
      join({ userId: "bob" });

      await expect(
        service.getStanding({ organizationId: ORGANIZATION_ID, userId: "alice" }),
      ).resolves.toEqual({ person: false, organization: true });
    });
  });

  describe("when the person holds no membership of the organisation", () => {
    /** @scenario A person removed from the organisation keeps the standing their account has */
    it("answers the person in standing", async () => {
      const { service, join } = harness();
      join({ userId: "bob" });

      const standing = await service.getStanding({
        organizationId: ORGANIZATION_ID,
        userId: "alice",
      });

      expect(standing.person).toBe(true);
    });
  });

  describe("when no person is asked", () => {
    describe("and the organisation has no members at all", () => {
      /** @scenario An organisation with no members yet stands */
      it("answers the organisation in standing", async () => {
        const { service } = harness();

        await expect(
          service.getStanding({ organizationId: ORGANIZATION_ID, userId: null }),
        ).resolves.toEqual({ person: true, organization: true });
      });
    });

    describe("and every member is deactivated or disabled", () => {
      /** @scenario An organisation where nobody stands is suspended */
      it("answers the organisation suspended", async () => {
        const { service, standings, join } = harness();
        join({ userId: "alice" });
        join({ userId: "bob", disabled: true });
        await standings.recordDeactivated({ userId: "alice", at: AT });

        const standing = await service.getStanding({
          organizationId: ORGANIZATION_ID,
          userId: null,
        });

        expect(standing.organization).toBe(false);
      });
    });
  });
});
