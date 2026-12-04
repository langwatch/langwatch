/**
 * The agents page over an in-memory staff access backend and a stubbed browser passkey.
 * Spec: modules/staff-access/specs/staff-access-pages.feature
 */

import type { StaffAccessSessionView } from "@langwatch/staff-access-contract";
import { nowInstant } from "@langwatch/time";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  APPROVAL_PASSKEY,
  backend,
  handledError,
  PASSKEY_ASSERTION,
  renderStaffAccess,
  session,
} from "../../../testing.tsx";
import { AgentsContent } from "../agents.screen.tsx";

const passkey = vi.hoisted(() => ({ startAuthentication: vi.fn() }));

vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: passkey.startAuthentication }));
vi.mock("../../../behavior/staff-access-api.ts", async () => ({
  staffAccessApi: (await import("../../../testing.tsx")).fakeStaffAccessApi,
}));

beforeEach(() => {
  backend.reset();
  passkey.startAuthentication.mockReset();
  passkey.startAuthentication.mockResolvedValue(PASSKEY_ASSERTION);
});

describe("given the feature is off", () => {
  beforeEach(() => {
    backend.overviewError = handledError("not_found", 404);
  });

  /** @scenario "The agents page reads as not found while the feature is off" */
  it("reads as not found with no agent controls", () => {
    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-not-found")).toHaveTextContent("Page not found");
    expect(screen.queryByTestId("staff-access-enrol-button")).toBeNull();
    expect(screen.queryByTestId("staff-access-revoke-all-button")).toBeNull();
  });
});

describe("given an operator with no passkey", () => {
  beforeEach(() => {
    backend.overview = {
      hasPasskey: false,
      approvalPasskey: null,
      requesters: [],
      sessions: [],
      awaitingYou: [],
    };
  });

  /** @scenario "An operator without a passkey is sent to add one before enrolling" */
  it("blocks enrolment and links to where passkeys are added", () => {
    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-passkey-required")).toHaveTextContent(
      "Add a passkey before you enrol an agent",
    );
    expect(screen.getByTestId("staff-access-add-passkey-link")).toHaveAttribute(
      "href",
      "/settings/security",
    );
    expect(screen.queryByTestId("staff-access-enrol-button")).toBeNull();
  });
});

describe("given an operator with a passkey", () => {
  it("lists their agents and every operator's sessions", () => {
    renderStaffAccess(<AgentsContent />);

    expect(screen.getAllByTestId("staff-access-requester-row")).toHaveLength(1);
    expect(screen.getByText("laptop agent")).toBeInTheDocument();
    const row = screen.getByTestId("staff-access-session-row");
    expect(within(row).getByText("ACME")).toBeInTheDocument();
    expect(within(row).getByText("olivia@langwatch.ai")).toBeInTheDocument();
    expect(within(row).getByText("Live")).toBeInTheDocument();
  });

  describe("when they enrol an agent", () => {
    /** @scenario "Enrolling an agent shows its requester key and setup command once" */
    it("signs, then shows the key and setup command once", async () => {
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-enrol-button"));

      await userEvent.click(await screen.findByTestId("staff-access-enrol-submit"));
      expect(await screen.findByText("Give the agent a name.")).toBeVisible();
      expect(backend.callsTo("enrolOptions")).toEqual([]);

      await userEvent.type(screen.getByTestId("staff-access-enrol-name-input"), "desk agent");
      await userEvent.click(screen.getByTestId("staff-access-enrol-submit"));

      expect(await screen.findByTestId("staff-access-requester-key")).toHaveTextContent(
        "lwsr_lookup123_s3cr3t",
      );
      expect(screen.getByTestId("staff-access-setup-command")).toHaveTextContent(
        "pbpaste | langwatch ops setup",
      );
      expect(screen.getByTestId("staff-access-setup-command")).not.toHaveTextContent("lwsr_");
      expect(screen.getByTestId("staff-access-requester-key-copy")).toBeInTheDocument();
      expect(backend.callsTo("enrol")).toEqual([
        { name: "desk agent", assertion: PASSKEY_ASSERTION },
      ]);

      await userEvent.click(screen.getByTestId("staff-access-enrol-done"));
      await waitFor(() => expect(screen.queryByTestId("staff-access-requester-key")).toBeNull());
      expect(screen.getAllByTestId("staff-access-requester-row")).toHaveLength(2);
    });

    /** @scenario "A failed refresh keeps the page" */
    it("keeps the key on screen when the next read fails", async () => {
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-enrol-button"));
      await userEvent.type(
        await screen.findByTestId("staff-access-enrol-name-input"),
        "desk agent",
      );
      await userEvent.click(screen.getByTestId("staff-access-enrol-submit"));
      await screen.findByTestId("staff-access-requester-key");

      act(() => {
        backend.overviewError = new Error("the server is restarting");
        backend.changed();
      });

      expect(screen.getByTestId("staff-access-requester-key")).toHaveTextContent(
        "lwsr_lookup123_s3cr3t",
      );
      expect(screen.getByText("Couldn't load agent access")).toBeInTheDocument();
    });

    /** @scenario "The requester key stays on screen until the operator presses Done" */
    it("keeps the key through Escape and a click outside", async () => {
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-enrol-button"));
      await userEvent.type(
        await screen.findByTestId("staff-access-enrol-name-input"),
        "desk agent",
      );
      await userEvent.click(screen.getByTestId("staff-access-enrol-submit"));
      await screen.findByTestId("staff-access-requester-key");

      await userEvent.keyboard("{Escape}");
      fireEvent.pointerDown(document.body);
      fireEvent.click(document.body);

      expect(screen.getByTestId("staff-access-requester-key")).toHaveTextContent(
        "lwsr_lookup123_s3cr3t",
      );
    });

    describe("and close the passkey prompt", () => {
      beforeEach(() => {
        passkey.startAuthentication.mockRejectedValue(
          Object.assign(new Error("closed"), { name: "NotAllowedError" }),
        );
      });

      /** @scenario "A cancelled passkey prompt enrols nothing" */
      it("says the check did not finish and enrols nothing", async () => {
        renderStaffAccess(<AgentsContent />);
        await userEvent.click(screen.getByTestId("staff-access-enrol-button"));
        await userEvent.type(
          await screen.findByTestId("staff-access-enrol-name-input"),
          "desk agent",
        );
        await userEvent.click(screen.getByTestId("staff-access-enrol-submit"));

        expect(await screen.findByTestId("staff-access-ceremony-failed")).toHaveTextContent(
          "The passkey check did not finish",
        );
        expect(backend.callsTo("enrol")).toEqual([]);
        expect(screen.queryByTestId("staff-access-requester-key")).toBeNull();
      });
    });
  });

  describe("when they revoke a live session", () => {
    /** @scenario "An operator revokes a live session from the agents page" */
    it("asks to confirm, then shows it revoked", async () => {
      renderStaffAccess(<AgentsContent />);
      const row = screen.getByTestId("staff-access-session-row");
      await userEvent.click(within(row).getByRole("button", { name: "Revoke" }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));

      await waitFor(() => expect(within(row).getByText("Revoked")).toBeInTheDocument());
      expect(backend.callsTo("revokeSession")).toEqual([{ requestId: "sar_1" }]);
      expect(backend.refetches).toBeGreaterThan(0);
      expect(within(row).queryByRole("button", { name: "Revoke" })).toBeNull();
    });

    it("offers no revoke on a session that already ended", () => {
      backend.overview = {
        hasPasskey: true,
        approvalPasskey: null,
        requesters: [],
        sessions: [session({ status: "expired" })],
        awaitingYou: [],
      };
      renderStaffAccess(<AgentsContent />);
      const row = screen.getByTestId("staff-access-session-row");
      expect(within(row).queryByRole("button", { name: "Revoke" })).toBeNull();
    });
  });

  describe("when they revoke an enrolled agent", () => {
    /** @scenario "Revoking an agent from the agents page ends its sessions on screen" */
    it("revokes it and reads the overview again, so its ended sessions show", async () => {
      backend.handlers.revokeRequester = () => {
        backend.overview = backend.overview && {
          ...backend.overview,
          sessions: backend.overview.sessions.map((row) => ({
            ...row,
            status: "revoked" as const,
            revokedAt: new Date().toISOString(),
          })),
        };
        return { ok: true };
      };
      renderStaffAccess(<AgentsContent />);
      const agentRow = screen.getByTestId("staff-access-requester-row");
      await userEvent.click(within(agentRow).getByRole("button", { name: "Revoke" }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));

      const sessionRow = screen.getByTestId("staff-access-session-row");
      await waitFor(() => expect(within(sessionRow).getByText("Revoked")).toBeInTheDocument());
      expect(backend.refetches).toBeGreaterThan(0);
    });
  });

  describe("when they use the kill switch", () => {
    /** @scenario "The kill switch needs the typed confirmation" */
    it("revokes nothing until the phrase is typed exactly", async () => {
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-revoke-all-button"));

      const input = await screen.findByTestId("staff-access-revoke-all-input");
      await userEvent.type(input, "revoke everything");
      await userEvent.click(screen.getByTestId("staff-access-revoke-all-confirm"));
      expect(await screen.findByText('Type "revoke all" exactly.')).toBeVisible();
      expect(backend.callsTo("revokeAll")).toEqual([]);

      await userEvent.clear(input);
      await userEvent.type(input, "revoke all");
      await userEvent.click(screen.getByTestId("staff-access-revoke-all-confirm"));

      expect(await screen.findByTestId("staff-access-revoke-all-result")).toHaveTextContent(
        "2 sessions were ended",
      );
      expect(backend.callsTo("revokeAll")).toEqual([{ confirmation: "revoke all" }]);
      expect(screen.queryByTestId("staff-access-revoke-all-failed")).toBeNull();
    });

    /** @scenario "The kill switch says how many sessions failed to end" */
    it("says how many failed and asks to run it again", async () => {
      backend.handlers.revokeAll = () => ({ revoked: 1, failed: 1 });
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-revoke-all-button"));
      await userEvent.type(
        await screen.findByTestId("staff-access-revoke-all-input"),
        "revoke all",
      );
      await userEvent.click(screen.getByTestId("staff-access-revoke-all-confirm"));

      expect(await screen.findByTestId("staff-access-revoke-all-failed")).toHaveTextContent(
        "1 session did not end cleanly",
      );
    });
  });
});

describe("given requests waiting for approval", () => {
  const waiting = (overrides: Partial<StaffAccessSessionView> = {}) =>
    session({
      status: "pending",
      approvedAt: null,
      redeemedAt: null,
      accessExpiresAt: null,
      expiresAt: nowInstant().add({ minutes: 119, seconds: 50 }).toString(),
      ...overrides,
    });
  const show = (...sessions: StaffAccessSessionView[]) => {
    backend.overview = {
      hasPasskey: true,
      approvalPasskey: null,
      requesters: [],
      sessions,
      awaitingYou: [],
    };
  };

  /** @scenario "The owner of a waiting request is offered Approve in the sessions list" */
  it("links the owner to the approval page", () => {
    show(waiting({ requestId: "sar_mine" }));

    renderStaffAccess(<AgentsContent />);

    const approve = screen.getByRole("link", { name: "Approve" });
    expect(approve).toHaveAttribute("href", "/ops/agents/approve/sar_mine");
  });

  /** @scenario "Another operator's waiting request offers no Approve" */
  it("offers no Approve on another operator's request, even under the reader's own email", () => {
    show(waiting({ isOwnedByViewer: false }));

    renderStaffAccess(<AgentsContent />);

    expect(screen.queryByRole("link", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Revoke" })).toBeVisible();
  });

  it.each(["approved", "redeemed", "denied", "expired", "revoked"] as const)(
    "offers no Approve on a request that is %s",
    (status) => {
      show(waiting({ status }));

      renderStaffAccess(<AgentsContent />);

      expect(screen.queryByRole("link", { name: "Approve" })).toBeNull();
    },
  );

  /** @scenario "A request that expires on screen loses its Approve" */
  it("drops Approve and Revoke when the request expires with the page open", async () => {
    show(waiting({ expiresAt: nowInstant().add({ seconds: 2 }).toString() }));

    backend.overview = { ...backend.overview!, awaitingYou: backend.overview!.sessions };
    renderStaffAccess(<AgentsContent />);
    expect(screen.getByRole("link", { name: "Approve" })).toBeVisible();
    expect(screen.getByTestId("staff-access-awaiting-row")).toBeVisible();

    await waitFor(() => expect(screen.queryByRole("link", { name: "Approve" })).toBeNull(), {
      timeout: 5000,
    });
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
    expect(screen.queryByTestId("staff-access-awaiting-row")).toBeNull();
  });

  /** @scenario "A waiting request says how long is left to approve it" */
  it("says how long is left to approve it", () => {
    show(waiting());

    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-session-row")).toHaveTextContent(
      "1 h 59 min left to approve",
    );
  });

  /** @scenario "A new request shows without reloading the page" */
  it("shows a new request when hinted or when the operator returns, and reads on no timer", () => {
    vi.useFakeTimers();
    try {
      show();
      renderStaffAccess(<AgentsContent />);

      show(waiting());
      act(() => void vi.advanceTimersByTime(60_000));
      expect(screen.queryByTestId("staff-access-session-row")).toBeNull();
      act(() => backend.changed());
      expect(screen.getAllByTestId("staff-access-session-row")).toHaveLength(1);

      show(waiting(), waiting({ requestId: "sar_2" }));
      fireEvent.focus(window);
      expect(screen.getAllByTestId("staff-access-session-row")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("given a request from your agent waiting for your passkey", () => {
  /** @scenario "The agents page lists the requests waiting for your approval" */
  it("lists it with a link to its approval page, and shows no list when nothing waits", () => {
    const waiting = session({
      requestId: "sar_wait",
      status: "pending",
      scopes: ["account:suspend"],
      organizationId: null,
      organizationName: null,
      subjects: [{ userId: "user_sam", email: "sam@example.test" }],
      reason: "suspend an abusive account",
      expiresAt: nowInstant().add({ minutes: 90 }).toString(),
    });
    backend.overview = {
      hasPasskey: true,
      approvalPasskey: null,
      requesters: [],
      sessions: [waiting],
      awaitingYou: [waiting],
    };
    const { unmount } = renderStaffAccess(<AgentsContent />);

    const row = screen.getByTestId("staff-access-awaiting-row");
    expect(row).toHaveTextContent("sam@example.test");
    expect(within(row).getByRole("link", { name: "Review" })).toHaveAttribute(
      "href",
      "/ops/agents/approve/sar_wait",
    );
    unmount();

    backend.overview = {
      hasPasskey: true,
      approvalPasskey: null,
      requesters: [],
      sessions: [],
      awaitingYou: [],
    };
    renderStaffAccess(<AgentsContent />);
    expect(screen.queryByTestId("staff-access-awaiting-row")).toBeNull();
  });
});

describe("given an operator with a passkey and none marked for approvals", () => {
  beforeEach(() => {
    backend.overview = { ...backend.overview!, approvalPasskey: null };
  });

  /** @scenario "The agents page offers to mark a passkey for approvals" */
  it("says only a marked passkey approves and marks the one the operator signs with", async () => {
    renderStaffAccess(<AgentsContent />);

    expect(screen.getByTestId("staff-access-approval-passkey-unmarked")).toHaveTextContent(
      "Only the passkey you mark here can approve",
    );
    await userEvent.click(screen.getByTestId("staff-access-mark-passkey-button"));

    expect(await screen.findByTestId("staff-access-approval-passkey")).toHaveTextContent(
      "Approvals use Work laptop",
    );
    expect(backend.callsTo("markApprovalPasskey")).toEqual([{ assertion: PASSKEY_ASSERTION }]);
  });

  describe("when the session is not a fresh sign-in", () => {
    beforeEach(() => {
      backend.handlers.markApprovalPasskeyOptions = () => {
        throw handledError("identity_reauthentication_required", 403);
      };
    });

    it("says why and marks nothing", async () => {
      renderStaffAccess(<AgentsContent />);
      await userEvent.click(screen.getByTestId("staff-access-mark-passkey-button"));

      await waitFor(() => expect(backend.callsTo("markApprovalPasskeyOptions")).toHaveLength(1));
      expect(backend.callsTo("markApprovalPasskey")).toEqual([]);
      expect(screen.getByTestId("staff-access-approval-passkey-unmarked")).toBeInTheDocument();
    });
  });
});

describe("given an operator who marked a passkey for approvals", () => {
  beforeEach(() => {
    backend.overview = { ...backend.overview!, approvalPasskey: APPROVAL_PASSKEY };
  });

  /** @scenario "The agents page shows the marked passkey and when it can approve" */
  it("names the passkey with when it was added and when it can approve", () => {
    renderStaffAccess(<AgentsContent />);

    const marked = screen.getByTestId("staff-access-approval-passkey");
    expect(marked).toHaveTextContent("Approvals use Work laptop");
    expect(marked).toHaveTextContent(/Added .*2026/);
    expect(marked).toHaveTextContent(/from .*2026/);
  });
});
