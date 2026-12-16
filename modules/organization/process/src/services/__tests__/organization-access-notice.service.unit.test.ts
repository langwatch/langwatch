/**
 * The mail behind seat requests, refused sign-ins and team access asks (ruling R5).
 * @see modules/organization/specs/seat-requests.feature
 * @see modules/organization/specs/team-access-waiting.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { MemoryAccessNoticeMailChannel } from "../../channels/memory/memory.access-notice-mail.channel.ts";
import { MemoryAccessNoticePushChannel } from "../../channels/memory/memory.access-notice-push.channel.ts";
import { MemoryOrganizationAccessNoticeRepository } from "../../repositories/memory/memory.organization-access-notice.repository.ts";
import { OrganizationAccessNoticeService } from "../organization-access-notice.service.ts";

const ORGANIZATION_ID = "org-acme";
const HOUR_MS = 60 * 60 * 1000;
const START = Date.UTC(2026, 10, 6, 9);

function notices() {
  const clock = { now: START };
  const outage = { recipients: false, nobody: false, bouncing: new Set<string>() };
  let ids = 0;
  const repository = MemoryOrganizationAccessNoticeRepository.create();
  const push = MemoryAccessNoticePushChannel.create();
  const mail = MemoryAccessNoticeMailChannel.create();
  const deliver = mail.sendSeatRequest.bind(mail);
  mail.sendSeatRequest = async (input) => {
    if (outage.bouncing.has(input.recipientEmail)) throw new Error("mailbox unavailable");
    await deliver(input);
  };
  /** Held open by a test to keep a team access send in flight. */
  const inFlight: { gate: Promise<void> | null } = { gate: null };
  const deliverTeamAccess = mail.sendTeamAccessRequest.bind(mail);
  mail.sendTeamAccessRequest = async (input) => {
    if (inFlight.gate) await inFlight.gate;
    if (outage.bouncing.has(input.recipientEmail)) throw new Error("mailbox unavailable");
    await deliverTeamAccess(input);
  };
  /** Runs at each wait of an ask that found another ask's send in flight. */
  const waits: { onPause: () => void; count: number } = { onPause: () => {}, count: 0 };
  const administrators = [
    { userId: "user-ada", email: "ada@acme.example" },
    { userId: "user-bo", email: "bo@acme.example" },
  ];
  const service = OrganizationAccessNoticeService.create({
    notices: repository,
    mail,
    push,
    context: {
      recipients: async () => {
        if (outage.recipients) throw new Error("recipients unavailable");
        if (outage.nobody) return [];
        return [
          { userId: "user-ada", email: "ada@acme.example" },
          { userId: "user-bill", email: "bill@acme.example" },
        ];
      },
      teamAccessRecipients: async () => administrators,
      organizationName: async () => "ACME",
      approval: async () => ({ kind: "contact_sales" }),
      findPushTenants: async () => ["project-acme"],
    },
    appUrl: null,
    requestsUrl: "https://app.langwatch.test/settings/members?tab=requests",
    now: () => clock.now,
    newId: () => `notice-${++ids}`,
    logger: createTestLogger().logger,
    pause: async () => {
      waits.count += 1;
      waits.onPause();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  });
  const askForTeam = (projectSlug?: string) =>
    service.recordTeamAccessRequest({
      organizationId: ORGANIZATION_ID,
      email: "lena@acme.example",
      name: "Lena",
      ...(projectSlug ? { projectSlug } : {}),
      requestedSlug: projectSlug ?? null,
    });
  const seatRequest = (email: string) =>
    service.record({
      organizationId: ORGANIZATION_ID,
      kind: "seat_request",
      email,
      name: null,
      idp: null,
      idpRefused: false,
    });
  return {
    askForTeam,
    clock,
    inFlight,
    mail,
    outage,
    push,
    repository,
    service,
    seatRequest,
    waits,
  };
}

describe("OrganizationAccessNoticeService", () => {
  describe("when two different people ask for a seat an hour apart", () => {
    /** @scenario "Each person's notice is mailed at once" */
    it("mails every recipient about each person, one mail per person", async () => {
      const { clock, mail, seatRequest } = notices();

      const first = await seatRequest("first@acme.example");
      clock.now += HOUR_MS;
      const second = await seatRequest("second@acme.example");

      expect([first, second]).toEqual([
        { recorded: true, mailed: true },
        { recorded: true, mailed: true },
      ]);
      expect(mail.seatRequests.map((sent) => [sent.recipientEmail, sent.personEmail])).toEqual([
        ["ada@acme.example", "first@acme.example"],
        ["bill@acme.example", "first@acme.example"],
        ["ada@acme.example", "second@acme.example"],
        ["bill@acme.example", "second@acme.example"],
      ]);
    });
  });

  describe("when the identity provider refuses the same person three times in a day", () => {
    /** @scenario "The same person is noticed at most once a day per kind" */
    it("records one notice naming them", async () => {
      const { mail, service } = notices();
      const refuse = () =>
        service.record({
          organizationId: ORGANIZATION_ID,
          kind: "idp_refused",
          email: "late@acme.example",
          name: null,
          idp: "okta",
          idpRefused: true,
        });

      const results = [await refuse(), await refuse(), await refuse()];

      expect(results.map((result) => result.recorded)).toEqual([true, false, false]);
      expect(mail.idpRefusals.map((sent) => sent.recipientEmail)).toEqual([
        "ada@acme.example",
        "bill@acme.example",
      ]);
    });
  });

  describe("when the seat request comes from a sign-in the identity provider refused", () => {
    it("names the provider in the mail it sends", async () => {
      const { mail, service } = notices();

      await service.record({
        organizationId: ORGANIZATION_ID,
        kind: "seat_request",
        email: "late@acme.example",
        name: null,
        idp: "okta",
        idpRefused: true,
      });

      expect(mail.seatRequests[0]?.idpRefused).toEqual({ idpName: "Okta" });
    });
  });

  describe("when no mail about a notice could be sent", () => {
    /** @scenario "A notice whose mail reached nobody is retried by the next arrival that day" */
    it("mails it when the same person arrives again that day", async () => {
      const { clock, mail, outage, seatRequest } = notices();
      outage.bouncing = new Set(["ada@acme.example", "bill@acme.example"]);

      const first = await seatRequest("late@acme.example");
      outage.bouncing.clear();
      clock.now += HOUR_MS;
      const second = await seatRequest("late@acme.example");

      expect([first, second]).toEqual([
        { recorded: true, mailed: false },
        { recorded: true, mailed: true },
      ]);
      expect(mail.seatRequests.map((sent) => sent.recipientEmail)).toEqual([
        "ada@acme.example",
        "bill@acme.example",
      ]);
    });

    /** @scenario "A notice whose mail reached nobody is retried by the next arrival that day" */
    it("retries a notice whose recipients could not be read", async () => {
      const { mail, outage, seatRequest } = notices();
      outage.recipients = true;

      const first = await seatRequest("late@acme.example");
      outage.recipients = false;
      const second = await seatRequest("late@acme.example");

      expect([first.mailed, second.mailed]).toEqual([false, true]);
      expect(mail.seatRequests).toHaveLength(2);
    });
  });

  describe("when the organization has no one to mail yet", () => {
    /** @scenario "A notice whose mail reached nobody is retried by the next arrival that day" */
    it("keeps the notice unmailed, so a later arrival that day mails it", async () => {
      const { mail, outage, seatRequest } = notices();
      outage.nobody = true;

      const first = await seatRequest("late@acme.example");
      outage.nobody = false;
      const second = await seatRequest("late@acme.example");

      expect([first.mailed, second.mailed]).toEqual([false, true]);
      expect(mail.seatRequests).toHaveLength(2);
    });
  });

  describe("when the mail reached one recipient and bounced for the other", () => {
    /** @scenario "A notice that reached one recipient is not mailed again that day" */
    it("keeps the notice as mailed", async () => {
      const { mail, outage, seatRequest } = notices();
      outage.bouncing = new Set(["ada@acme.example"]);

      const first = await seatRequest("late@acme.example");
      outage.bouncing.clear();
      const second = await seatRequest("late@acme.example");

      expect([first, second]).toEqual([
        { recorded: true, mailed: true },
        { recorded: false, mailed: false },
      ]);
      expect(mail.seatRequests.map((sent) => sent.recipientEmail)).toEqual(["bill@acme.example"]);
    });
  });

  describe("when a team access ask reached one administrator and bounced for the other", () => {
    /** @scenario "A request that reached only some administrators is retried for the rest" */
    it("answers sent and mails the one it missed on the next ask that day", async () => {
      const { askForTeam, mail, outage } = notices();
      outage.bouncing = new Set(["bo@acme.example"]);

      const first = await askForTeam();
      outage.bouncing.clear();
      const second = await askForTeam();
      const third = await askForTeam();

      expect([first.outcome, second.outcome, third.outcome]).toEqual([
        "sent",
        "sent",
        "already_sent",
      ]);
      expect(mail.teamAccessRequests.map((sent) => sent.recipientEmail)).toEqual([
        "ada@acme.example",
        "bo@acme.example",
      ]);
    });
  });

  describe("when the mail went to every administrator but its delivery could not be marked", () => {
    /** @scenario "A request whose delivery could not be recorded is settled later without new mail" */
    it("answers pending meanwhile, then settles it after the lease without mailing again", async () => {
      const { askForTeam, clock, mail, repository } = notices();
      const markDelivered = repository.markDelivered.bind(repository);
      repository.markDelivered = async () => {
        throw new Error("notice log unavailable");
      };

      const first = await askForTeam();
      repository.markDelivered = markDelivered;
      const meanwhile = await askForTeam();
      clock.now += 3 * 60 * 1000;
      const later = await askForTeam();
      const after = await askForTeam();

      expect([first, meanwhile, later, after].map((answer) => answer.outcome)).toEqual([
        "sent",
        "pending",
        "sent",
        "already_sent",
      ]);
      expect(mail.teamAccessRequests.map((sent) => sent.recipientEmail)).toEqual([
        "ada@acme.example",
        "bo@acme.example",
      ]);
    });
  });

  describe("when a member asks from a project link after today's mail went", () => {
    /** @scenario "A project request after today's mail says that project was not named" */
    it("mails nobody again and says the project was not named", async () => {
      const { askForTeam, mail } = notices();

      await askForTeam();
      const fromLink = await askForTeam("billing-bot");

      expect(fromLink.outcome).toBe("already_sent_without_project");
      expect(mail.teamAccessRequests).toHaveLength(2);
    });

    /** @scenario "A second request on the same day mails nobody again" */
    it("answers already_sent when today's mail named that same project", async () => {
      const { askForTeam, mail } = notices();

      await askForTeam("billing-bot");
      const again = await askForTeam("billing-bot");

      expect(again.outcome).toBe("already_sent");
      expect(mail.teamAccessRequests.map((sent) => sent.projectSlug)).toEqual([
        "billing-bot",
        "billing-bot",
      ]);
    });
  });

  describe("when a second team access ask arrives while the first is still sending", () => {
    /** @scenario "A second request while the first is still sending waits for its answer" */
    it("answers already_sent only once the first send reached the administrators", async () => {
      const { askForTeam, inFlight, waits } = notices();
      let open = () => {};
      inFlight.gate = new Promise((resolve) => {
        open = resolve;
      });
      const first = askForTeam();
      await new Promise((resolve) => setTimeout(resolve, 0));
      let secondAnswer: string | null = null;
      const second = askForTeam().then((answer) => {
        secondAnswer = answer.outcome;
        return answer;
      });
      waits.onPause = () => {
        expect(secondAnswer).toBeNull();
        inFlight.gate = null;
        open();
      };

      expect((await first).outcome).toBe("sent");
      expect((await second).outcome).toBe("already_sent");
      expect(waits.count).toBeGreaterThan(0);
    });

    /** @scenario "A second request that outwaits the first send answers that it is pending" */
    it("answers pending, not not_delivered, while the first send has not settled", async () => {
      const { askForTeam, inFlight, waits } = notices();
      let open = () => {};
      inFlight.gate = new Promise((resolve) => {
        open = resolve;
      });
      const first = askForTeam();
      await new Promise((resolve) => setTimeout(resolve, 0));

      const second = await askForTeam();
      inFlight.gate = null;
      open();

      expect(second.outcome).toBe("pending");
      expect(waits.count).toBe(20);
      expect((await first).outcome).toBe("sent");
    });

    /** @scenario "A second request while the first is still sending waits for its answer" */
    it("does not answer already_sent when the first send reached nobody", async () => {
      const { askForTeam, inFlight, outage, waits } = notices();
      outage.bouncing = new Set(["ada@acme.example", "bo@acme.example"]);
      let open = () => {};
      inFlight.gate = new Promise((resolve) => {
        open = resolve;
      });
      const first = askForTeam();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const second = askForTeam();
      waits.onPause = () => {
        inFlight.gate = null;
        open();
      };

      expect((await first).outcome).toBe("not_delivered");
      expect((await second).outcome).toBe("not_delivered");
    });
  });

  describe("when a member asks for a seat and the notice log is down", () => {
    /** @scenario "Administrators and Billing members get an in-app push when a member asks" */
    it("still pushes the administrators before the notice write fails", async () => {
      const { push, repository, service } = notices();
      const failure = new Error("notice log unavailable");
      repository.record = async () => {
        throw failure;
      };

      await expect(
        service.record({
          organizationId: ORGANIZATION_ID,
          kind: "seat_request",
          email: "lena@acme.example",
          name: "Lena",
          idp: null,
          idpRefused: false,
          askedFor: { reason: "run the workbench" },
          seatRequestId: "seat-request-1",
        }),
      ).rejects.toBe(failure);
      expect(push.pushes.map((sent) => sent.userId)).toEqual(["user-ada", "user-bill"]);
    });
  });
});
