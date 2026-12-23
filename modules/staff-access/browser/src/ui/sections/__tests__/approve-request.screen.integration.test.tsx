/**
 * The approval page over an in-memory staff access backend and a stubbed browser passkey.
 * Spec: modules/staff-access/specs/staff-access-pages.feature
 */

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  approvalView,
  backend,
  handledError,
  PASSKEY_ASSERTION,
  renderStaffAccess,
  session,
} from "../../../testing.tsx";
import { ApproveRequestContent } from "../approve-request.screen.tsx";

const passkey = vi.hoisted(() => ({ startAuthentication: vi.fn() }));

vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: passkey.startAuthentication }));
vi.mock("../../../behavior/staff-access-api.ts", async () => ({
  staffAccessApi: (await import("../../../testing.tsx")).fakeStaffAccessApi,
}));

function renderPage() {
  return renderStaffAccess(<ApproveRequestContent requestId="sar_1" />);
}

beforeEach(() => {
  backend.reset();
  passkey.startAuthentication.mockReset();
  passkey.startAuthentication.mockResolvedValue(PASSKEY_ASSERTION);
});

describe("given a pending request", () => {
  describe("when its reason holds markup", () => {
    beforeEach(() => {
      backend.approval = approvalView({
        scopes: ["org:metadata", "ops:read"],
        reason: "<b>urgent</b> <img src=x onerror=alert(1)> fix the evaluator",
      });
    });

    /** @scenario "The approval page shows the request with the reason as plain text" */
    it("shows everything the signature approves, the reason as text", () => {
      renderPage();

      expect(screen.getByTestId("staff-access-organization-name")).toHaveTextContent("ACME");
      expect(screen.getByText("org_acme")).toBeInTheDocument();
      expect(screen.getByText("Organization metadata")).toBeInTheDocument();
      expect(screen.getByText("Ops read")).toBeInTheDocument();
      expect(screen.getByText(/No trace, prompt or dataset content/)).toBeInTheDocument();
      expect(screen.getByText("olivia-mbp")).toBeInTheDocument();
      expect(screen.getByText("203.0.113.7")).toBeInTheDocument();
      expect(screen.getByTestId("staff-access-approval-countdown")).toHaveTextContent(
        /In \d+ (h|min|s)\b.* unless you decide first/,
      );

      const reason = screen.getByTestId("staff-access-reason");
      expect(reason.textContent).toBe(
        "<b>urgent</b> <img src=x onerror=alert(1)> fix the evaluator",
      );
      expect(reason.querySelector("b")).toBeNull();
      expect(reason.querySelector("img")).toBeNull();
    });
  });

  describe("when it names ops functions", () => {
    /** @scenario "The approval page shows the functions it approves" */
    it("lists each function with its title", () => {
      renderPage();

      const functions = screen.getByTestId("staff-access-functions");
      expect(functions).toHaveTextContent("org.snapshot");
      expect(functions).toHaveTextContent("Plan, member and project counts, creation and flags");
    });
  });

  describe("when the operator approves a metadata request", () => {
    /** @scenario "A decided request leaves the waiting list at once" */
    it("signs the server's options and approves with the assertion", async () => {
      backend.overview = {
        hasPasskey: true,
        requesters: [],
        sessions: [session({ status: "pending" })],
        awaitingYou: [],
      };
      renderPage();
      await userEvent.click(screen.getByTestId("staff-access-approve-button"));

      await screen.findByTestId("staff-access-phase-approved");
      expect(backend.callsTo("approvalOptions")).toEqual([
        { requestId: "sar_1", spendApproved: false },
      ]);
      expect(backend.callsTo("approve")).toEqual([
        { requestId: "sar_1", spendApproved: false, assertion: PASSKEY_ASSERTION },
      ]);
      expect(screen.queryByTestId("staff-access-approve-button")).toBeNull();
      expect(backend.overview?.sessions.map(({ status }) => status)).toEqual(["approved"]);
    });
  });

  /** @scenario "A late answer to an approval never puts a session back" */
  it("keeps a session that started before the approval answered", async () => {
    backend.overview = {
      hasPasskey: true,
      requesters: [],
      sessions: [session({ status: "redeemed" })],
      awaitingYou: [],
    };
    renderPage();
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.overview?.sessions.map(({ status }) => status)).toEqual(["redeemed"]);
  });

  describe("when the operator denies it", () => {
    /** @scenario "A decided request leaves the waiting list at once" */
    it("shows it denied", async () => {
      const waiting = session({ status: "pending" });
      backend.overview = {
        hasPasskey: true,
        requesters: [],
        sessions: [waiting],
        awaitingYou: [waiting],
      };
      renderPage();
      await userEvent.click(screen.getByTestId("staff-access-deny-button"));

      await screen.findByTestId("staff-access-phase-denied");
      expect(backend.callsTo("deny")).toEqual([{ requestId: "sar_1" }]);
      expect(backend.overview?.sessions.map(({ status }) => status)).toEqual(["denied"]);
      expect(backend.overview?.awaitingYou).toEqual([]);
    });

    /** @scenario "A decided request leaves the waiting list at once" */
    it("keeps it denied when a list read from before the decision answers late", async () => {
      const waiting = session({ status: "pending" });
      const before = {
        hasPasskey: true,
        requesters: [],
        sessions: [waiting],
        awaitingYou: [waiting],
      };
      backend.overview = before;
      backend.landOverviewRead = () => void (backend.overview = before);
      renderPage();
      await userEvent.click(screen.getByTestId("staff-access-deny-button"));

      await screen.findByTestId("staff-access-phase-denied");
      await waitFor(() => expect(backend.overview?.awaitingYou).toEqual([]));
      backend.landOverviewRead?.();
      expect(backend.overview.awaitingYou).toEqual([]);
    });
  });
});

describe("given a pending content request", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["org:content"],
      typedNameRequired: { withSpend: true, withoutSpend: true },
    });
  });

  /** @scenario "Content access asks for the organization name before the passkey" */
  it("warns, asks for the organization name, then signs with it", async () => {
    renderPage();
    expect(screen.getByTestId("staff-access-content-warning")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("staff-access-approve-button"));
    expect(await screen.findByText("Type the organization name exactly as shown.")).toBeVisible();
    expect(passkey.startAuthentication).not.toHaveBeenCalled();
    expect(backend.callsTo("approvalOptions")).toEqual([]);

    await userEvent.type(screen.getByTestId("staff-access-typed-name-input"), "ACME Corp");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));
    expect(passkey.startAuthentication).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByTestId("staff-access-typed-name-input"));
    await userEvent.type(screen.getByTestId("staff-access-typed-name-input"), "ACME");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.callsTo("approvalOptions")).toEqual([
      { requestId: "sar_1", spendApproved: false, typedOrganizationName: "ACME" },
    ]);
  });
});

const SAM_PREVIEW = {
  userId: "user_sam",
  userEmail: "sam@example.test",
  userName: "Sam",
  ownOrganizations: [{ organizationId: "org_own", organizationName: "Sam's org", projects: 2 }],
  sharedOrganizations: [
    {
      organizationId: "org_team",
      organizationName: "Team org",
      otherActiveMembers: 3,
      otherMembers: [],
      projects: 1,
    },
  ],
  openSuspension: null,
};

describe("given a pending suspend request", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["account:suspend"],
      organizationId: null,
      organizationName: null,
      functions: [],
      subjects: [{ userId: "user_sam", email: "sam@example.test" }],
      reason: "suspend an abusive account",
      typedAccountEmailRequired: true,
      suspendPreviews: {
        accounts: [{ userId: "user_sam", outcome: "previewed", preview: SAM_PREVIEW }],
      },
    });
  });

  /** @scenario "The approval page shows the account to suspend" */
  it("shows the account, what is switched off and what is left alone", () => {
    renderPage();

    expect(screen.getByTestId("staff-access-subject-email")).toHaveTextContent("sam@example.test");
    expect(screen.getByText("user_sam")).toBeInTheDocument();
    expect(screen.getByTestId("staff-access-suspend-own")).toHaveTextContent("Sam's org2 projects");
    expect(screen.getByTestId("staff-access-suspend-shared")).toHaveTextContent(
      "Team org3 other active members",
    );
  });

  /** @scenario "A suspend approval asks for the account's email before the passkey" */
  it("signs only once the account's email is typed, and sends it", async () => {
    renderPage();

    await userEvent.click(screen.getByTestId("staff-access-approve-button"));
    expect(await screen.findByText("Type the account's email exactly as shown.")).toBeVisible();
    expect(backend.callsTo("approvalOptions")).toEqual([]);

    await userEvent.type(screen.getByTestId("staff-access-typed-email-input"), "SAM@example.test ");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.callsTo("approvalOptions")).toEqual([
      { requestId: "sar_1", spendApproved: false, typedAccountEmail: "SAM@example.test" },
    ]);
    expect(passkey.startAuthentication).toHaveBeenCalledTimes(1);
  });
});

describe("given a pending suspend request naming Sam and Tom", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["account:suspend"],
      organizationId: null,
      organizationName: null,
      functions: [],
      subjects: [
        { userId: "user_sam", email: "sam@example.test" },
        { userId: "user_tom", email: "tom@example.test" },
      ],
      reason: "suspend abusive accounts",
      typedAccountEmailRequired: true,
      suspendPreviews: {
        accounts: [
          { userId: "user_sam", outcome: "previewed", preview: SAM_PREVIEW },
          {
            userId: "user_tom",
            outcome: "previewed",
            preview: { ...SAM_PREVIEW, userId: "user_tom", userEmail: "tom@example.test" },
          },
        ],
      },
    });
  });

  /** @scenario "The approval page lists every account to suspend" */
  it("lists both accounts, each with its preview", () => {
    renderPage();

    expect(
      screen.getAllByTestId("staff-access-subject-email").map((node) => node.textContent),
    ).toEqual(["sam@example.test", "tom@example.test"]);
    expect(screen.getAllByTestId("staff-access-suspend-preview")).toHaveLength(2);
  });

  /** @scenario "A batch approval asks for every account's email" */
  it("signs only once both emails are typed, one per line, in any order", async () => {
    renderPage();
    const input = screen.getByTestId("staff-access-typed-email-input");

    await userEvent.type(input, "sam@example.test");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));
    expect(
      await screen.findByText("Type every account's email exactly as shown, one per line."),
    ).toBeVisible();
    expect(backend.callsTo("approvalOptions")).toEqual([]);

    await userEvent.type(input, "{enter}tom@example.test");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.callsTo("approvalOptions")).toEqual([
      {
        requestId: "sar_1",
        spendApproved: false,
        typedAccountEmail: "sam@example.test\ntom@example.test",
      },
    ]);
  });
});

describe("given a pending copy target request", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["copy:target"],
      organizationId: "org_globex",
      organizationName: "Globex",
      counterpartOrganizationId: "org_acme",
      counterpartOrganizationName: "ACME",
      copyGrant: ["project:create", "datasets:create"],
      typedNameRequired: { withSpend: true, withoutSpend: true },
    });
  });

  /** @scenario "The approval page shows the other organization and the target grant" */
  it("shows the copy direction and what the copy may create before signing", () => {
    renderPage();

    expect(screen.getByText("Copy into this organization")).toBeInTheDocument();
    expect(screen.getByTestId("staff-access-copy-direction")).toHaveTextContent(
      "From ACME into Globex",
    );
    const grant = screen.getByTestId("staff-access-copy-grant");
    expect(grant).toHaveTextContent("project:create");
    expect(grant).toHaveTextContent("datasets:create");
  });
});

describe("given a pending copy source request", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["copy:source"],
      organizationId: "org_acme",
      organizationName: "ACME",
      counterpartOrganizationId: "org_globex",
      counterpartOrganizationName: "Globex",
      typedNameRequired: { withSpend: true, withoutSpend: true },
    });
  });

  /** @scenario "The approval page shows the other organization and the target grant" */
  it("shows the copy leaving this organization and lists nothing it may create", () => {
    renderPage();

    expect(screen.getByText("Copy from this organization")).toBeInTheDocument();
    expect(screen.getByTestId("staff-access-copy-direction")).toHaveTextContent(
      "From ACME into Globex",
    );
    expect(screen.queryByTestId("staff-access-copy-grant")).not.toBeInTheDocument();
  });
});

describe("given a pending support request", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["org:support"],
      spendOffered: true,
      typedNameRequired: { withSpend: true, withoutSpend: false },
    });
  });

  /** @scenario "Spend is off by default and ticking it asks for the organization name" */
  it("starts with spend off and asks for the name only once spend is ticked", async () => {
    renderPage();
    const tick = screen.getByTestId("staff-access-spend-tick");
    expect(tick).not.toBeChecked();
    expect(screen.queryByTestId("staff-access-typed-name-input")).toBeNull();
    expect(screen.queryByTestId("staff-access-content-warning")).toBeNull();

    await userEvent.click(tick);
    expect(tick).toBeChecked();
    await userEvent.type(screen.getByTestId("staff-access-typed-name-input"), "ACME");
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.callsTo("approve")).toEqual([
      {
        requestId: "sar_1",
        spendApproved: true,
        typedOrganizationName: "ACME",
        assertion: PASSKEY_ASSERTION,
      },
    ]);
  });
});

describe("given the server refuses the passkey assertion", () => {
  beforeEach(() => {
    let refusals = 1;
    backend.handlers.approve = () => {
      if (refusals-- > 0) {
        throw handledError("passkey_assertion_refused", 403, {
          reason: "user_verification_missing",
        });
      }
      return { ...backend.approval, status: "approved" };
    };
  });

  /** @scenario "A refused passkey is shown plainly with a retry" */
  it("says why, keeps the request pending and retries", async () => {
    renderPage();
    await userEvent.click(screen.getByTestId("staff-access-approve-button"));

    const failure = await screen.findByTestId("staff-access-ceremony-failed");
    expect(failure).toHaveTextContent("That passkey didn't confirm it was you");
    expect(screen.getByTestId("staff-access-approve-button")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTestId("staff-access-phase-approved");
    expect(backend.callsTo("approve")).toHaveLength(2);
  });

  describe("when the operator closes the passkey prompt instead", () => {
    beforeEach(() => {
      passkey.startAuthentication.mockRejectedValue(
        Object.assign(new Error("closed"), { name: "NotAllowedError" }),
      );
    });

    it("says the check did not finish and approves nothing", async () => {
      renderPage();
      await userEvent.click(screen.getByTestId("staff-access-approve-button"));

      expect(await screen.findByTestId("staff-access-ceremony-failed")).toHaveTextContent(
        "The passkey check did not finish",
      );
      expect(backend.callsTo("approve")).toEqual([]);
    });
  });
});

describe("given the request is not the operator's", () => {
  beforeEach(() => {
    backend.approvalError = handledError("not_found", 404);
  });

  /** @scenario "A request the operator may not open reads as not found" */
  it("reads as not found with no approve button", () => {
    renderPage();
    expect(screen.getByTestId("staff-access-request-not-found")).toHaveTextContent(
      "Request not found",
    );
    expect(screen.queryByTestId("staff-access-approve-button")).toBeNull();
  });
});

describe("given a request that is no longer pending", () => {
  /** @scenario "A decided or expired request shows its outcome and offers no approval" */
  it.each([
    [
      "expired by the clock",
      { status: "pending" as const, expiresAt: "2026-01-01T00:00:00.000Z" },
      "staff-access-phase-expired",
    ],
    ["expired", { status: "expired" as const }, "staff-access-phase-expired"],
    ["approved", { status: "approved" as const }, "staff-access-phase-approved"],
    [
      "approved but never picked up",
      { status: "approved" as const, expiresAt: "2026-01-01T00:00:00.000Z" },
      "staff-access-phase-lapsed",
    ],
    [
      "expired after approval",
      { status: "expired" as const, approvedAt: "2026-01-01T00:00:00.000Z" },
      "staff-access-phase-lapsed",
    ],
    ["redeemed", { status: "redeemed" as const }, "staff-access-phase-live"],
    [
      "redeemed past its hour",
      {
        status: "redeemed" as const,
        redeemedAt: "2026-01-01T00:00:00.000Z",
        accessExpiresAt: "2026-01-01T01:00:00.000Z",
      },
      "staff-access-phase-ended",
    ],
    [
      "expired after its session",
      {
        status: "expired" as const,
        approvedAt: "2026-01-01T00:00:00.000Z",
        redeemedAt: "2026-01-01T00:00:00.000Z",
      },
      "staff-access-phase-ended",
    ],
    ["denied", { status: "denied" as const }, "staff-access-phase-denied"],
    ["revoked", { status: "revoked" as const }, "staff-access-phase-revoked"],
  ])("shows a request %s as its outcome", (_label, overrides, testId) => {
    backend.approval = approvalView(overrides);
    renderPage();

    expect(screen.getByTestId(testId)).toBeInTheDocument();
    expect(screen.queryByTestId("staff-access-approve-button")).toBeNull();
    expect(screen.queryByTestId("staff-access-approval-countdown")).toBeNull();
  });

  describe("when it expires while the operator is approving", () => {
    beforeEach(() => {
      backend.handlers.approve = () => {
        backend.approval = approvalView({ status: "expired" });
        throw handledError("request_expired", 410, { requestId: "sar_1" });
      };
    });

    it("rereads the request and shows it expired", async () => {
      renderPage();
      await userEvent.click(screen.getByTestId("staff-access-approve-button"));

      await waitFor(() =>
        expect(screen.getByTestId("staff-access-phase-expired")).toBeInTheDocument(),
      );
    });
  });
});

describe("given a pending ban-domain request naming two domains", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["signup:ban-domain"],
      organizationId: null,
      organizationName: null,
      functions: [],
      bannedDomains: ["a.example", "b.example"],
      reason: "Sign-up wave",
    });
  });

  /** @scenario "The approval page shows the domains to ban" */
  it("lists both domains and says the approval bans nothing else and never unbans", () => {
    renderPage();

    expect(
      screen.getAllByTestId("staff-access-banned-domain").map((node) => node.textContent),
    ).toEqual(["a.example", "b.example"]);
    expect(screen.getByTestId("staff-access-reason")).toHaveTextContent("Sign-up wave");
    expect(screen.getByTestId("staff-access-banned-domains-limit")).toHaveTextContent(
      "cannot ban any other domain with this approval, and cannot unban",
    );
  });
});

describe("given a pending plus-address request naming two domains", () => {
  const plusView = (change: "allow" | "remove") =>
    approvalView({
      scopes: ["signup:allow-plus-domain"],
      organizationId: null,
      organizationName: null,
      functions: [],
      plusAddressDomains: ["a.example", "b.example"],
      plusAddressChange: change,
      reason: "Team testing with plus addresses",
    });

  /** @scenario "The approval page shows the change and the domains" */
  it("lists both domains to allow beside the reason and says the approval changes nothing else", () => {
    backend.approval = plusView("allow");
    renderPage();

    expect(screen.getByText("Domains to allow (2)")).toBeInTheDocument();
    expect(
      screen.getAllByTestId("staff-access-plus-address-domain").map((node) => node.textContent),
    ).toEqual(["a.example", "b.example"]);
    expect(screen.getByTestId("staff-access-reason")).toHaveTextContent(
      "Team testing with plus addresses",
    );
    expect(screen.getByTestId("staff-access-plus-address-domains-limit")).toHaveTextContent(
      "The agent can make this change once, then the approval ends. It cannot change any other domain with this approval.",
    );
    expect(
      screen.getByText("None. Plus-address domains apply to new sign-ups across the installation."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Change which domains let plus addresses share an inbox"),
    ).toBeInTheDocument();
  });

  /** @scenario "The approval page shows the change and the domains" */
  it("lists the domains to stop allowing on a request to remove them", () => {
    backend.approval = plusView("remove");
    renderPage();

    expect(screen.getByText("Domains to stop allowing (2)")).toBeInTheDocument();
    expect(screen.queryByText("Domains to allow (2)")).not.toBeInTheDocument();
    expect(
      screen.getAllByTestId("staff-access-plus-address-domain").map((node) => node.textContent),
    ).toEqual(["a.example", "b.example"]);
  });
});

describe("given a pending lease request of 240 minutes", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["ops:lease"],
      organizationId: null,
      organizationName: null,
      functions: [],
      leaseMinutes: 240,
      reason: "Review new sign-ups",
    });
  });

  /** @scenario "The approval page shows the lease length and the mail names it" */
  it("shows the four hour lease and what the lease may and may not do", () => {
    renderPage();

    expect(screen.getByTestId("staff-access-lease-length")).toHaveTextContent(
      "4 hours, from when the agent starts it",
    );
    expect(screen.getByText(/It cannot undo either/)).toBeInTheDocument();
  });

  /** @scenario "The approval page shows the lease length and the mail names it" */
  it.each([
    ["approved", { status: "approved" as const }, "staff-access-phase-approved"],
    ["in use", { status: "redeemed" as const }, "staff-access-phase-live"],
  ])("names the lease length, not one hour, once %s", (_label, overrides, testId) => {
    backend.approval = {
      ...backend.approval,
      ...approvalView({ ...overrides, leaseMinutes: 240 }),
    };
    renderPage();

    expect(screen.getByTestId(testId)).toHaveTextContent("lasts 4 hours from pickup");
    expect(screen.getByTestId(testId)).not.toHaveTextContent("one hour");
  });
});

describe("given a pending feature flag request for two organizations", () => {
  beforeEach(() => {
    backend.approval = approvalView({
      scopes: ["platform:feature-flag-rule"],
      organizationId: null,
      organizationName: null,
      functions: [],
      featureFlagRule: {
        flagKey: "release_pii_redaction_model_free",
        enabled: true,
        organizations: [
          { id: "org_acme", name: "ACME" },
          { id: "org_globex", name: "Globex" },
        ],
      },
      reason: "Free PII model",
    });
  });

  /** @scenario "The approval page shows the flag, the value and every organization by name" */
  it("shows the flag, on, and both organizations by name before signing", () => {
    renderPage();

    expect(screen.getByTestId("staff-access-feature-flag-key")).toHaveTextContent(
      "release_pii_redaction_model_free",
    );
    expect(screen.getByTestId("staff-access-feature-flag-value")).toHaveTextContent("On");
    expect(
      screen
        .getAllByTestId("staff-access-feature-flag-organization")
        .map((node) => node.textContent),
    ).toEqual(["ACME", "Globex"]);
  });
});
