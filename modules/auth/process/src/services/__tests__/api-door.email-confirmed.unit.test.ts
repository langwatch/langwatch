/**
 * auth answers the door's email check (ADR-220): a person by their own address, an ownerless key
 * by its project's organization (else its own), nobody where no email is sent. User,
 * organization, authz (the project's scope) and notification are the real modules, over memory.
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { authzOverMemory } from "@langwatch/authz-process/testing";
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { describe, expect, it } from "vitest";

import { ApiDoorService } from "../api-door.service.ts";
import {
  DOOR_PROJECT,
  emailCheckDoorPeers,
  placeDoorProject,
} from "./support/email-check-door-peers.ts";

const ACME = DOOR_PROJECT.organizationId;

/**
 * The door over the real modules. `members` seats people in ACME, each confirmed or not; `sam` is
 * the person checked, confirmed or not. Authz places the project in ACME; mail names SMTP or none.
 */
async function door({
  samConfirmed = false,
  sendsEmail = true,
  members = [],
}: {
  samConfirmed?: boolean;
  sendsEmail?: boolean;
  members?: { email: string; emailVerified: boolean }[];
}) {
  const { users } = usersOverMemory();
  const { organizations, seatMember } = await organizationsOverMemory();
  const { authz: scopes, placeProject } = authzOverMemory();
  placeDoorProject({ placeProject });
  const { notifications } = await notificationsOverMemory({ sendsEmail });
  const sam = await users.create({
    name: "Sam",
    email: "sam@acme.test",
    addressConfirmed: samConfirmed,
  });
  for (const member of members) {
    const { id } = await users.create({
      name: member.email,
      email: member.email,
      addressConfirmed: member.emailVerified,
    });
    seatMember({ organizationId: ACME, user: { id, ...member } });
  }
  const peers = emailCheckDoorPeers({ users, organizations, authz: scopes, notifications });
  const { authz } = ApiDoorService.create(peers).door();

  const check = ({
    userId,
    projectId,
    organizationId = null,
  }: {
    userId: string | null;
    projectId: string | null;
    organizationId?: string | null;
  }) => authz.assertEmailConfirmed({ userId, projectId, organizationId });

  return { check, sam: sam.id };
}

const CONFIRMED_MEMBER = { email: "ada@acme.test", emailVerified: true };
const UNCONFIRMED_MEMBER = { email: "bo@acme.test", emailVerified: false };

/** The refusal's code, or null when the check let the caller pass. */
async function refusalOf(answer: Promise<void>): Promise<string | null> {
  return answer.then(
    () => null,
    (error: unknown) => (error as { code?: string }).code ?? "unhandled",
  );
}

describe("given an installation that sends email", () => {
  describe("when a person whose address is confirmed is checked", () => {
    it("lets them pass", async () => {
      const { check, sam } = await door({ samConfirmed: true });

      expect(await refusalOf(check({ userId: sam, projectId: DOOR_PROJECT.id }))).toBeNull();
    });
  });

  describe("when a person whose address is unconfirmed is checked", () => {
    it("refuses them with email_confirmation_required, whatever their organization holds", async () => {
      const { check, sam } = await door({ members: [CONFIRMED_MEMBER] });

      expect(await refusalOf(check({ userId: sam, projectId: DOOR_PROJECT.id }))).toBe(
        "email_confirmation_required",
      );
    });
  });

  describe("when a person no store holds is checked", () => {
    it("refuses them with email_confirmation_required", async () => {
      const { check } = await door({ members: [CONFIRMED_MEMBER] });

      expect(await refusalOf(check({ userId: "user_nobody", projectId: DOOR_PROJECT.id }))).toBe(
        "email_confirmation_required",
      );
    });
  });

  describe("when an ownerless key is checked at its project", () => {
    it("asks the project's organization and follows its answer", async () => {
      const holding = await door({ members: [CONFIRMED_MEMBER, UNCONFIRMED_MEMBER] });
      const unconfirmedOnly = await door({ members: [UNCONFIRMED_MEMBER] });

      const answers = {
        holding: await refusalOf(holding.check({ userId: null, projectId: DOOR_PROJECT.id })),
        unconfirmedOnly: await refusalOf(
          unconfirmedOnly.check({ userId: null, projectId: DOOR_PROJECT.id }),
        ),
      };

      expect(answers).toEqual({ holding: null, unconfirmedOnly: "email_confirmation_required" });
    });

    it("refuses a key naming nothing it is known by, or an unknown project", async () => {
      const { check } = await door({ members: [CONFIRMED_MEMBER] });

      const answers = [
        await refusalOf(check({ userId: null, projectId: null, organizationId: null })),
        await refusalOf(check({ userId: null, projectId: "project_gone" })),
      ];

      expect(answers).toEqual(["email_confirmation_required", "email_confirmation_required"]);
    });

    /** @scenario "An ownerless key is judged by one organization for both gates" */
    it("follows the organization the door resolved, never reading the project's again", async () => {
      const holding = await door({ members: [CONFIRMED_MEMBER] });
      const unconfirmedOnly = await door({ members: [UNCONFIRMED_MEMBER] });
      const resolved = { userId: null, projectId: "project_unplaced", organizationId: ACME };

      const answers = {
        holding: await refusalOf(holding.check(resolved)),
        unconfirmedOnly: await refusalOf(unconfirmedOnly.check(resolved)),
      };

      expect(answers).toEqual({ holding: null, unconfirmedOnly: "email_confirmation_required" });
    });
  });

  describe("when an ownerless key that names no project is checked at its organization", () => {
    /** @scenario "An ownerless organization key is judged by its organization" */
    it("asks that organization and follows its answer", async () => {
      const holding = await door({ members: [CONFIRMED_MEMBER] });
      const unconfirmedOnly = await door({ members: [UNCONFIRMED_MEMBER] });
      const orgKey = { userId: null, projectId: null, organizationId: ACME };

      const answers = {
        holding: await refusalOf(holding.check(orgKey)),
        unconfirmedOnly: await refusalOf(unconfirmedOnly.check(orgKey)),
      };

      expect(answers).toEqual({ holding: null, unconfirmedOnly: "email_confirmation_required" });
    });
  });
});

describe("given an installation with no way to send email", () => {
  describe("when a person whose address is unconfirmed is checked", () => {
    /** @scenario "An installation with no email configured refuses nobody for an unconfirmed address" */
    it("lets the person and an ownerless key pass", async () => {
      const { check, sam } = await door({ sendsEmail: false });

      const answers = [
        await refusalOf(check({ userId: sam, projectId: DOOR_PROJECT.id })),
        await refusalOf(check({ userId: null, projectId: null })),
      ];

      expect(answers).toEqual([null, null]);
    });

    /** @scenario "An installation with no email configured refuses nobody for an unconfirmed address" */
    it("does not look the caller up: a person and a project no store holds pass too", async () => {
      const { check } = await door({ sendsEmail: false });

      const answers = [
        await refusalOf(check({ userId: "user_nobody", projectId: "project_gone" })),
        await refusalOf(check({ userId: null, projectId: "project_gone" })),
      ];

      expect(answers).toEqual([null, null]);
    });
  });
});
