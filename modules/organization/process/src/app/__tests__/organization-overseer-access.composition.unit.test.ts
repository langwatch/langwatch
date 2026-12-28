/**
 * @vitest-environment node
 * An organization's request for overseer access, over the composed module: stored once, told to
 * LangWatch staff, and never turning access on.
 * @see modules/organization/specs/overseer-access-request.feature
 */
import { describe, expect, it } from "vitest";

import {
  ADA,
  BEA,
  ORGANIZATION_ID,
  overseerAccessApplication,
} from "./support/overseer-access-application.ts";

const ask = { organizationId: ORGANIZATION_ID, reason: "Our security review needs it" };
const requestedByAda = {
  status: "requested",
  requestedBy: "Ada Admin",
  requestedAt: expect.any(Number),
  isStaffTold: true,
  hasStaffChannel: true,
};
const requestedUntold = { ...requestedByAda, isStaffTold: false };

describe("overseer access", () => {
  describe("when an admin asks while it is off", () => {
    /** @scenario "An admin asks for overseer access" */
    it("stores who, when and why, and tells staff on their own Slack", async () => {
      const { app, staffSlack, stored } = await overseerAccessApplication();
      await expect(app.getOverseerAccess({ organizationId: ORGANIZATION_ID })).resolves.toEqual({
        status: "none",
      });

      await expect(app.requestOverseerAccess(ask, ADA)).resolves.toEqual(requestedByAda);

      await expect(stored()).resolves.toEqual([
        {
          organizationId: ORGANIZATION_ID,
          requestedByUserId: ADA.id,
          reason: ask.reason,
          requestedAt: expect.any(Number),
          staffNotifiedAt: expect.any(Number),
        },
      ]);
      expect(staffSlack.posted).toHaveLength(1);
      const notice = JSON.stringify(staffSlack.posted[0]?.message);
      for (const said of ["Acme", ADA.name, ADA.email, ask.reason]) expect(notice).toContain(said);
    });
  });

  describe("when another admin asks again", () => {
    /** @scenario "Asking again does not create a second request" */
    it("answers with the first request, keeps it as it was and tells nobody twice", async () => {
      const { app, staffSlack, stored } = await overseerAccessApplication();
      await app.requestOverseerAccess(ask, ADA);
      const first = await stored();

      await expect(app.requestOverseerAccess({ ...ask, reason: "Me too" }, BEA)).resolves.toEqual(
        requestedByAda,
      );

      await expect(stored()).resolves.toEqual(first);
      expect(staffSlack.posted).toHaveLength(1);
    });
  });

  describe("when it is on already", () => {
    /** @scenario "Nothing is asked for while overseer access is on" */
    it("says so, and stores and sends nothing", async () => {
      const { app, staffSlack, stored } = await overseerAccessApplication({ isOn: true });

      await expect(app.requestOverseerAccess(ask, ADA)).resolves.toEqual({ status: "on" });

      await expect(stored()).resolves.toEqual([]);
      expect(staffSlack.posted).toEqual([]);
    });
  });

  describe("when LangWatch's Slack does not answer", () => {
    /** @scenario "A notice that fails does not lose the request" */
    it("keeps the request, marked as not told to staff", async () => {
      const { app, staffSlack, stored } = await overseerAccessApplication();
      staffSlack.outage = new Error("slack down");

      await expect(app.requestOverseerAccess(ask, ADA)).resolves.toEqual(requestedUntold);

      await expect(stored()).resolves.toMatchObject([
        { requestedByUserId: ADA.id, reason: ask.reason, staffNotifiedAt: null },
      ]);
    });

    /** @scenario "Asking again sends a notice that staff did not get" */
    it("sends the notice of the first request on the next ask, and only until it arrives", async () => {
      const { app, staffSlack, stored } = await overseerAccessApplication();
      staffSlack.outage = new Error("slack down");
      await app.requestOverseerAccess(ask, ADA);
      const [first] = await stored();
      staffSlack.outage = null;

      const again = { ...ask, reason: "Me too" };
      await expect(app.requestOverseerAccess(again, BEA)).resolves.toEqual(requestedByAda);

      await expect(stored()).resolves.toEqual([{ ...first, staffNotifiedAt: expect.any(Number) }]);
      expect(staffSlack.posted).toHaveLength(1);
      const notice = JSON.stringify(staffSlack.posted[0]?.message);
      for (const said of [ADA.name, ask.reason]) expect(notice).toContain(said);

      await app.requestOverseerAccess(again, BEA);
      expect(staffSlack.posted).toHaveLength(1);
    });
  });

  describe("when it was turned on after a request, and is off again", () => {
    /** @scenario "A request is answered once overseer access is on" */
    it("offers to ask again, and stores and tells staff of the new request", async () => {
      const { app, access, staffSlack, stored } = await overseerAccessApplication();
      const where = { organizationId: ORGANIZATION_ID };
      await app.requestOverseerAccess(ask, ADA);

      access.isOn = true;
      await expect(app.getOverseerAccess(where)).resolves.toEqual({ status: "on" });
      access.isOn = false;

      await expect(app.getOverseerAccess(where)).resolves.toEqual({ status: "none" });
      await app.requestOverseerAccess(ask, BEA);
      await expect(stored()).resolves.toMatchObject([{ requestedByUserId: BEA.id }]);
      expect(staffSlack.posted).toHaveLength(2);
    });
  });

  describe("when the person who asked has an empty name", () => {
    /** @scenario "Someone with no name is shown by their email" */
    it.each(["", " "])("shows their email for the name %j", async (name) => {
      const { app } = await overseerAccessApplication({ people: [{ ...ADA, name }] });

      await expect(app.requestOverseerAccess(ask, ADA)).resolves.toMatchObject({
        requestedBy: ADA.email,
      });
    });
  });

  describe("when the installation has no staff Slack", () => {
    /** @scenario "An installation without the staff Slack keeps the request" */
    it("keeps the request, and says staff cannot be told from here", async () => {
      const { app, stored } = await overseerAccessApplication({ hasStaffSlack: false });

      await expect(
        app.requestOverseerAccess({ organizationId: ORGANIZATION_ID }, ADA),
      ).resolves.toEqual({ ...requestedUntold, hasStaffChannel: false });

      await expect(stored()).resolves.toMatchObject([{ reason: null, staffNotifiedAt: null }]);
    });
  });
});
