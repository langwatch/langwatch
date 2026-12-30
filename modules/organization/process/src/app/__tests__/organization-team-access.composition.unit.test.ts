/**
 * A member on no team reads whom to ask and asks to be added to one.
 * @see modules/organization/specs/team-access-waiting.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import { application, ORGANIZATION_ID } from "./support/seat-requests-application.ts";

const codeOf = (error: unknown) => (HandledError.isHandled(error) ? error.code : undefined);
const scope = { organizationId: ORGANIZATION_ID };

describe("given a member on no team", () => {
  describe("when they read whom to ask", () => {
    /** @scenario "The waiting page names the support contact first, then the administrators" */
    it("names the support contact, then the administrators with their address", async () => {
      const { app, memory } = await application();
      const organization = memory.organizations.get(ORGANIZATION_ID);
      if (organization) organization.supportContact = "Ask #it-help on Slack";

      const contacts = await app.getTeamAccessContacts(scope);

      expect(contacts.supportContact).toBe("Ask #it-help on Slack");
      expect(contacts.administrators).toEqual([{ name: "Ada Admin", email: "ada@acme.example" }]);
    });

    /** @scenario "A Billing-only member is neither named nor mailed as an administrator" */
    it("leaves out a Billing member, who cannot add anyone to a team", async () => {
      const { app } = await application();

      const contacts = await app.getTeamAccessContacts(scope);

      expect(contacts.administrators.map((contact) => contact.email)).not.toContain(
        "bill@acme.example",
      );
    });

    /** @scenario "An administrator with an empty display name is named by their address" */
    it("names an administrator whose display name is empty by their address", async () => {
      const { app, memory } = await application();
      const ada = [...memory.users.values()].find((user) => user.email === "ada@acme.example");
      if (ada) ada.name = "";

      const contacts = await app.getTeamAccessContacts(scope);

      expect(contacts.administrators).toEqual([
        { name: "ada@acme.example", email: "ada@acme.example" },
      ]);
    });

    it("answers no support contact when the organization set none", async () => {
      const { app } = await application();

      expect((await app.getTeamAccessContacts(scope)).supportContact).toBeNull();
    });
  });

  describe("when they press Request access", () => {
    /** @scenario "Request access mails every administrator and answers that it was sent" */
    it("mails every administrator a link to the Users page and answers sent", async () => {
      const { app, liteMember, mail } = await application();
      const lena = liteMember({ email: "lena@acme.example", name: "Lena Lite" });

      const answer = await app.requestTeamAccess(scope, lena.caller);

      expect(answer.outcome).toBe("sent");
      expect(mail.teamAccessRequests.map((sent) => sent.recipientEmail)).toEqual([
        "ada@acme.example",
      ]);
      expect(mail.teamAccessRequests[0]).toMatchObject({
        personEmail: "lena@acme.example",
        personName: "Lena Lite",
        organizationName: "ACME",
        projectSlug: null,
        requestsUrl: "https://app.langwatch.test/settings/directory?tab=people",
      });
      expect(mail.seatRequests).toEqual([]);
    });

    /** @scenario "A request from a project link names that project to the administrators" */
    it("carries the project link the member could not open into the mail", async () => {
      const { app, liteMember, mail, projectIn } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      await projectIn({ organizationId: ORGANIZATION_ID, slug: "billing-bot" });

      await app.requestTeamAccess({ ...scope, projectSlug: "billing-bot" }, lena.caller);

      expect(mail.teamAccessRequests[0]?.projectSlug).toBe("billing-bot");
    });
  });

  describe("when the project link belongs to another organization they are a member of", () => {
    /** @scenario "A project link of another organization asks that organization's administrators" */
    it("mails that organization's administrators, naming the project", async () => {
      const { app, joinAsLite, liteMember, mail, projectIn } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      await projectIn({
        organizationId: "org-globex",
        slug: "globex-bot",
        admin: { id: "user-gus", email: "gus@globex.example" },
      });
      joinAsLite({ userId: lena.userId, organizationId: "org-globex" });

      const answer = await app.requestTeamAccess(
        { ...scope, projectSlug: "globex-bot" },
        lena.caller,
      );

      expect(answer.outcome).toBe("sent");
      expect(
        mail.teamAccessRequests.map((sent) => [sent.recipientEmail, sent.projectSlug]),
      ).toEqual([["gus@globex.example", "globex-bot"]]);
    });
  });

  describe("when the project link belongs to an organization they are not in, or to none", () => {
    /** @scenario "A project link outside the member's organizations is not named" */
    it("asks the selected organization's administrators without naming the project", async () => {
      const { app, liteMember, mail, projectIn } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      await projectIn({
        organizationId: "org-globex",
        slug: "globex-bot",
        admin: { id: "user-gus", email: "gus@globex.example" },
      });

      const elsewhere = await app.requestTeamAccess(
        { ...scope, projectSlug: "globex-bot" },
        lena.caller,
      );
      const nowhere = await app.requestTeamAccess(
        { ...scope, projectSlug: "no-such-project" },
        lena.caller,
      );

      expect([elsewhere.outcome, nowhere.outcome]).toEqual([
        "sent",
        "already_sent_without_project",
      ]);
      expect(
        mail.teamAccessRequests.map((sent) => [sent.recipientEmail, sent.projectSlug]),
      ).toEqual([["ada@acme.example", null]]);
    });
  });

  describe("when they ask again the same day from a live project link and an unknown one", () => {
    /** @scenario "A same-day repeat answers alike for a live project link and an unknown one" */
    it("answers both alike, so the answer never tells which project exists", async () => {
      const { app, liteMember, mail, projectIn } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      await projectIn({ organizationId: ORGANIZATION_ID, slug: "billing-bot" });
      await app.requestTeamAccess(scope, lena.caller);

      const live = await app.requestTeamAccess(
        { ...scope, projectSlug: "billing-bot" },
        lena.caller,
      );
      const unknown = await app.requestTeamAccess(
        { ...scope, projectSlug: "no-such-project" },
        lena.caller,
      );

      expect([live.outcome, unknown.outcome]).toEqual([
        "already_sent_without_project",
        "already_sent_without_project",
      ]);
      expect(mail.teamAccessRequests).toHaveLength(1);
    });
  });

  describe("when they press it again the same day", () => {
    /** @scenario "A second request on the same day mails nobody again" */
    it("mails nobody again and answers already_sent", async () => {
      const { app, liteMember, mail } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      await app.requestTeamAccess(scope, lena.caller);
      const mailed = mail.teamAccessRequests.length;

      const again = await app.requestTeamAccess(scope, lena.caller);

      expect(again.outcome).toBe("already_sent");
      expect(mail.teamAccessRequests).toHaveLength(mailed);
    });
  });

  describe("when no mail can be sent", () => {
    /** @scenario "A request no mail could carry says so" */
    it("answers not_delivered and lets the member ask again the same day", async () => {
      const { app, liteMember, mail } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      mail.failTeamAccessRequests = true;

      const failed = await app.requestTeamAccess(scope, lena.caller);
      expect(failed.outcome).toBe("not_delivered");

      mail.failTeamAccessRequests = false;
      const retried = await app.requestTeamAccess(scope, lena.caller);
      expect(retried.outcome).toBe("sent");
      expect(mail.teamAccessRequests).toHaveLength(1);
    });
  });

  describe("when their account has no email address", () => {
    /** @scenario "A member whose account has no email address cannot request access" */
    it("refuses with seat_request_no_email and mails nobody", async () => {
      const { app, memory, liteMember, mail } = await application();
      const lena = liteMember({ email: "lena@acme.example" });
      const user = memory.users.get(lena.userId);
      if (user) user.email = null;

      const refusal = await app
        .requestTeamAccess(scope, lena.caller)
        .catch((error: unknown) => error);

      expect(codeOf(refusal)).toBe("seat_request_no_email");
      expect(mail.teamAccessRequests).toEqual([]);
    });
  });
});
