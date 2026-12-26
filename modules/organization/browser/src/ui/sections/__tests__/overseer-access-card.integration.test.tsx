import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
/**
 * @vitest-environment jsdom
 * The overseer access card, over the real wire with only the network answered.
 * @see modules/organization/specs/overseer-access-request.feature
 */
import "@testing-library/jest-dom/vitest";
import type { OverseerAccessStatus } from "@langwatch/organization-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { FakeOrganizationHost, renderWithOrganizationHost } from "../../../testing.tsx";
import { OverseerAccessCard } from "../overseer-access-card.tsx";

const NONE: OverseerAccessStatus = { status: "none" };

/** The overseer access procedures as the wire reaches them. */
const backend = {
  access: NONE as OverseerAccessStatus,
  isReadFailing: false,
  isAskFailing: false,
  isStaffReachable: true,
  hasStaffChannel: true,
  calls: [] as UiProcedureCall[],
  respond: async (call: UiProcedureCall): Promise<unknown> => {
    backend.calls.push(call);
    if (call.path === "overseerAccess.status") {
      if (backend.isReadFailing) throw new UiProcedureRefusal("permission_denied", 403);
      return backend.access;
    }
    if (call.path === "overseerAccess.request") {
      if (backend.isAskFailing) throw new UiProcedureRefusal("internal_error", 500);
      backend.access = {
        status: "requested",
        requestedBy: "Ada Admin",
        requestedAt: Date.UTC(2026, 11, 23, 12),
        isStaffTold: backend.hasStaffChannel && backend.isStaffReachable,
        hasStaffChannel: backend.hasStaffChannel,
      };
      return backend.access;
    }
    throw new Error(`the card called ${call.path}, which this backend does not answer`);
  },
};

const renderCard = (host = new FakeOrganizationHost()) =>
  renderWithOrganizationHost(<OverseerAccessCard />, host, { answer: backend.respond });

const askButton = () => screen.findByRole("button", { name: "Request overseer access" });

afterEach(() => {
  cleanup();
  backend.access = NONE;
  backend.isReadFailing = false;
  backend.isAskFailing = false;
  backend.isStaffReachable = true;
  backend.hasStaffChannel = true;
  backend.calls = [];
});

describe("the overseer access card", () => {
  describe("given an admin of an organization that has not asked", () => {
    /** @scenario "An admin asks from the card" */
    it("says what it is, sends the reason by keyboard, then says who asked and when", async () => {
      renderCard();
      await askButton();
      expect(screen.getByText(/Personal projects are private to their owner/)).toBeVisible();

      await userEvent.type(
        screen.getByRole("textbox", { name: "Reason (optional)" }),
        "  Security review{Enter}",
      );

      expect(
        await screen.findByText(/^Requested by Ada Admin on .*2026.*We'll get back to you\.$/),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: "Request overseer access" })).toBeNull();
      expect(
        backend.calls
          .filter(({ path }) => path === "overseerAccess.request")
          .map(({ input }) => input),
      ).toEqual([{ organizationId: "org-1", reason: "Security review" }]);
    });

    /** @scenario "A request that could not be sent keeps what was written" */
    it("shows the error and keeps the reason to send again", async () => {
      backend.isAskFailing = true;
      const { host } = renderCard();
      const button = await askButton();
      const reason = screen.getByRole("textbox", { name: "Reason (optional)" });
      await userEvent.type(reason, "Security review");

      await userEvent.click(button);

      await waitFor(() =>
        expect(host.failures).toEqual([
          expect.objectContaining({ fallbackTitle: "Couldn't request overseer access" }),
        ]),
      );
      expect(reason).toHaveValue("Security review");
      expect(await askButton()).toBeEnabled();
    });
  });

  describe("given a request that LangWatch staff never got", () => {
    /** @scenario "A request that did not reach LangWatch can be sent again from the card" */
    it("says so and offers to try again, until staff were told", async () => {
      backend.isStaffReachable = false;
      renderCard();
      await userEvent.click(await askButton());

      expect(
        await screen.findByText(
          /^Requested by Ada Admin on .*2026\. We couldn't reach our team\.$/,
        ),
      ).toBeVisible();
      expect(screen.queryByText(/We'll get back to you/)).toBeNull();

      backend.isStaffReachable = true;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(await screen.findByText(/We'll get back to you\.$/)).toBeVisible();
      expect(screen.queryByRole("button")).toBeNull();
      expect(
        backend.calls
          .filter(({ path }) => path === "overseerAccess.request")
          .map(({ input }) => input),
      ).toEqual([{ organizationId: "org-1" }, { organizationId: "org-1" }]);
    });
  });

  describe("given an installation that cannot tell LangWatch staff", () => {
    /** @scenario "The card on an installation without the staff Slack says who to ask" */
    it("says the request is saved and who to ask, and offers no way to try again", async () => {
      backend.hasStaffChannel = false;
      renderCard();
      await userEvent.click(await askButton());

      expect(
        await screen.findByText(
          /^Requested by Ada Admin on .*2026\. Your request is saved\. Ask whoever runs your LangWatch installation to turn on overseer access\.$/,
        ),
      ).toBeVisible();
      expect(screen.queryByText(/We couldn't reach our team/)).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    });
  });

  describe("given overseer access is on", () => {
    /** @scenario "The card says when overseer access is on" */
    it("says so and links to the audit log", async () => {
      backend.access = { status: "on" };
      renderCard();

      expect(
        await screen.findByText(/Overseer access is on for your organization's admins/),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "audit log" })).toHaveAttribute(
        "href",
        "/settings/audit-log",
      );
      expect(screen.queryByRole("button")).toBeNull();
    });
  });

  describe("given a member who is not an admin", () => {
    /** @scenario "Only admins see the card" */
    it("draws nothing and reads nothing", () => {
      renderCard(new FakeOrganizationHost({ grants: new Set(["organization:view"]) }));

      expect(screen.queryByTestId("overseer-access-card")).toBeNull();
      expect(backend.calls).toEqual([]);
    });
  });

  describe("given the request cannot be read", () => {
    /** @scenario "A card that cannot load offers to try again" */
    it("says so, offers no way to ask, and loads on another try", async () => {
      backend.isReadFailing = true;
      renderCard();
      const retry = await screen.findByRole("button", { name: "Try again" });
      expect(screen.queryByRole("button", { name: "Request overseer access" })).toBeNull();

      backend.isReadFailing = false;
      await userEvent.click(retry);

      expect(await askButton()).toBeVisible();
    });
  });
});
