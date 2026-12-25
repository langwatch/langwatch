/**
 * The Ops suspensions page over an in-memory backend and a stubbed browser passkey.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  backend,
  PASSKEY_ASSERTION,
  preview,
  renderSuspensions,
  suspension,
} from "../../../testing.tsx";
import { SuspensionsContent } from "../suspensions.screen.tsx";

const passkey = vi.hoisted(() => ({ startAuthentication: vi.fn() }));

vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: passkey.startAuthentication }));
vi.mock("@langwatch/api/web", async () => ({
  createModuleApi: (await import("../../../testing.tsx")).createFakeAccountSuspensionApi,
}));

beforeEach(() => {
  backend.reset();
  passkey.startAuthentication.mockReset();
  passkey.startAuthentication.mockResolvedValue(PASSKEY_ASSERTION);
});

describe("given an operator with a passkey", () => {
  /** @scenario "The Ops page suspends an account with a reason and a passkey" */
  it("looks the person up, shows what changes, asks for a reason, then signs", async () => {
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");

    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    expect(await within(dialog).findByTestId("suspension-preview-own")).toHaveTextContent(
      "Sam's org",
    );
    expect(within(dialog).getByTestId("suspension-preview-shared")).toHaveTextContent(
      "ravi@example.test",
    );

    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    expect(await within(dialog).findByText("Give a reason.")).toBeVisible();
    expect(backend.callsTo("decisionOptions")).toEqual([]);

    await userEvent.type(within(dialog).getByTestId("suspension-reason-input"), "abuse report");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    expect(await screen.findByTestId("suspension-summary")).toHaveTextContent("2 API keys");
    const decision = { action: "suspend", userIds: ["user_sam"], reason: "abuse report" };
    expect(backend.callsTo("decisionOptions")).toEqual([decision]);
    expect(backend.callsTo("decide")).toEqual([
      { ...decision, issuedAtMs: 1_000, assertion: PASSKEY_ASSERTION },
    ]);
  });

  /** @scenario "The Ops switch-off dialog warns about a paid seat and still lets the operator go on" */
  it("warns that the person holds a paid seat, names the organization, and still signs", async () => {
    backend.previews.set("user_sam", {
      userId: "user_sam",
      outcome: "previewed",
      preview: preview({
        paidSeatOrganizations: [{ organizationId: "org_acme", organizationName: "Acme Ltd" }],
      }),
    });
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");

    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    const warning = await within(dialog).findByTestId("suspension-preview-paid-seat");
    expect(warning).toHaveTextContent("Holds a paid seat");
    expect(warning).toHaveTextContent("This person holds a paid seat in Acme Ltd.");
    await userEvent.type(within(dialog).getByTestId("suspension-reason-input"), "abuse report");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    expect(await screen.findByTestId("suspension-summary")).toBeVisible();
  });

  /** @scenario "The Ops switch-off dialog warns about a paid seat and still lets the operator go on" */
  it("shows no paid-seat warning for a person with no paid seat", async () => {
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");

    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    await within(dialog).findByTestId("suspension-preview-own");
    expect(within(dialog).queryByTestId("suspension-preview-paid-seat")).toBeNull();
  });

  /** @scenario "The Ops page suspends an account with a reason and a passkey" */
  it("changes nothing when the passkey prompt is closed", async () => {
    passkey.startAuthentication.mockRejectedValue(
      Object.assign(new Error("closed"), { name: "NotAllowedError" }),
    );
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    await userEvent.type(
      await within(dialog).findByTestId("suspension-reason-input"),
      "abuse report",
    );
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    expect(await within(dialog).findByTestId("suspension-failure")).toHaveTextContent(
      "The passkey check did not finish",
    );
    expect(backend.callsTo("decide")).toEqual([]);
  });

  /** @scenario "The Ops page lifts a suspension with a reason and a passkey" */
  it("lifts an open suspension and says what stays off", async () => {
    backend.overview = {
      hasPasskey: true,
      suspensions: [
        suspension(),
        suspension({ id: "suspension_0", liftedAt: "2026-11-01T00:00:00.000Z", status: "lifted" }),
      ],
    };
    backend.handlers.decide = () => ({
      action: "unsuspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "lifted",
          result: {
            suspension: suspension({ status: "lifted", liftedAt: "2026-11-28T11:00:00.000Z" }),
            accountReactivated: true,
            membershipsRestored: 1,
            membershipsNotRestored: [],
            runnersResumed: 0,
            failedSteps: [],
            staysOff: ["api_keys", "legacy_project_keys", "cli_logins"],
          },
        },
      ],
    });
    renderSuspensions(<SuspensionsContent />);

    const rows = screen.getAllByTestId("suspension-row");
    expect(within(rows[1] as HTMLElement).queryByRole("button", { name: "Lift" })).toBeNull();
    await userEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Lift" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByTestId("suspension-lift-submit"));
    expect(await within(dialog).findByText("Give a reason.")).toBeVisible();
    await userEvent.type(within(dialog).getByTestId("suspension-lift-reason-input"), "appeal");
    await userEvent.click(within(dialog).getByTestId("suspension-lift-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("suspension-stays-off")).toHaveTextContent(
        "API keys, legacy project keys, CLI logins",
      ),
    );
    expect(backend.callsTo("decisionOptions")).toEqual([
      { action: "unsuspend", userIds: ["user_sam"], reason: "appeal" },
    ]);
  });

  /** @scenario "A failed refresh keeps the suspensions on screen" */
  it("shows the refresh failure above the table it already has", () => {
    backend.overview = { hasPasskey: true, suspensions: [suspension()] };
    backend.overviewError = new Error("network down");
    renderSuspensions(<SuspensionsContent />);

    expect(screen.getByText("Couldn't load suspensions")).toBeVisible();
    expect(screen.getAllByTestId("suspension-row")).toHaveLength(1);
  });

  /** @scenario "The Ops page names the steps a lift could not finish" */
  it("says the lift finished part way and names the account step", async () => {
    backend.overview = { hasPasskey: true, suspensions: [suspension()] };
    backend.handlers.decide = () => ({
      action: "unsuspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "lifted",
          result: {
            suspension: suspension({ status: "lifting" }),
            accountReactivated: false,
            membershipsRestored: 1,
            membershipsNotRestored: [],
            runnersResumed: 0,
            failedSteps: ["account"],
            staysOff: ["api_keys"],
          },
        },
      ],
    });
    renderSuspensions(<SuspensionsContent />);

    await userEvent.click(screen.getByRole("button", { name: "Lift" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByTestId("suspension-lift-reason-input"), "appeal");
    await userEvent.click(within(dialog).getByTestId("suspension-lift-submit"));

    expect(await screen.findByText("Suspension lifted part way")).toBeVisible();
    expect(screen.getByTestId("suspension-lift-failed-steps")).toHaveTextContent("Lift again");
    expect(screen.queryByText(/stays deactivated/)).toBeNull();
  });

  /** @scenario "The Ops page suspends several accounts with one reason and one passkey" */
  it("previews several people, signs once and names the one refused", async () => {
    backend.previews.set("user_tom", {
      userId: "user_tom",
      outcome: "previewed",
      preview: preview({ userId: "user_tom", userEmail: "tom@example.test" }),
    });
    backend.previews.set("user_priya", {
      userId: "user_priya",
      outcome: "refused",
      code: "account_suspension_operator_refused",
      message: "A platform operator cannot be suspended.",
    });
    backend.handlers.decide = () => ({
      action: "suspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: { suspension: suspension(), changed: suspension().counts },
        },
        {
          userId: "user_tom",
          outcome: "suspended",
          result: {
            suspension: suspension({ userId: "user_tom", userEmail: "tom@example.test" }),
            changed: suspension().counts,
          },
        },
        {
          userId: "user_priya",
          outcome: "refused",
          code: "account_suspension_operator_refused",
          message: "A platform operator cannot be suspended.",
        },
      ],
    });
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");

    await userEvent.type(
      within(dialog).getByTestId("suspension-user-id-input"),
      "user_sam{enter}user_tom{enter}user_priya",
    );
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    expect(
      (await within(dialog).findAllByTestId("suspension-preview-email")).map(
        (node) => node.textContent,
      ),
    ).toEqual(["sam@example.test", "tom@example.test"]);
    expect(within(dialog).getByTestId("suspension-preview-refused")).toHaveTextContent(
      "user_priya will not be suspended",
    );

    await userEvent.type(within(dialog).getByTestId("suspension-reason-input"), "abuse report");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    expect(await screen.findAllByTestId("suspension-summary")).toHaveLength(2);
    expect(screen.getByText("2 of 3 accounts suspended")).toBeVisible();
    expect(screen.getByTestId("suspension-refused")).toHaveTextContent("user_priya");
    expect(backend.callsTo("decisionOptions")).toEqual([
      {
        action: "suspend",
        userIds: ["user_sam", "user_tom", "user_priya"],
        reason: "abuse report",
      },
    ]);
    expect(passkey.startAuthentication).toHaveBeenCalledTimes(1);
  });

  /** @scenario "The Ops page says when a suspension finished only part way" */
  it("heads the result as part way and names what did and did not finish", async () => {
    const unfinished = suspension({ status: "suspending", failedSteps: ["memberships"] });
    backend.handlers.decide = () => ({
      action: "suspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: { suspension: unfinished, changed: unfinished.counts },
        },
      ],
    });
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    await within(dialog).findByTestId("suspension-preview-own");
    await userEvent.type(within(dialog).getByTestId("suspension-reason-input"), "abuse report");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    expect(await screen.findByText("Account suspended part way")).toBeVisible();
    expect(screen.queryByText("Account suspended")).toBeNull();
    const summary = screen.getByTestId("suspension-summary");
    expect(summary).toHaveTextContent("Switched off for sam@example.test: Sign-in");
    expect(summary).toHaveTextContent("Some steps did not finish");
    expect(summary).toHaveTextContent("Memberships");
  });

  /** @scenario "The Ops page says when a lift took the suspension back while it ran" */
  it("heads a result a lift took back as lifted and claims nothing switched off", async () => {
    const takenBack = suspension({ status: "lifted", failedSteps: [] });
    backend.handlers.decide = () => ({
      action: "suspend",
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: { suspension: takenBack, changed: takenBack.counts },
        },
      ],
    });
    renderSuspensions(<SuspensionsContent />);
    await userEvent.click(screen.getByTestId("suspension-open-button"));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByTestId("suspension-user-id-input"), "user_sam");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));
    await within(dialog).findByTestId("suspension-preview-own");
    await userEvent.type(within(dialog).getByTestId("suspension-reason-input"), "abuse report");
    await userEvent.click(within(dialog).getByTestId("suspension-submit"));

    expect(await screen.findByText("Suspension lifted before it finished")).toBeVisible();
    expect(screen.queryByText("Account suspended")).toBeNull();
    const summary = screen.getByTestId("suspension-summary");
    expect(summary).not.toHaveTextContent("Switched off for");
    expect(summary).toHaveTextContent("A lift of this suspension landed while it ran");
  });

  /** @scenario "The Ops page shows a suspension that failed, with the step that failed" */
  it("marks a failed suspension with its failed step and retries, and still offers a lift", () => {
    backend.overview = {
      hasPasskey: true,
      suspensions: [suspension({ status: "failed", failedSteps: ["virtual_keys"], retries: 5 })],
    };
    renderSuspensions(<SuspensionsContent />);

    const [row] = screen.getAllByTestId("suspension-row");
    expect(within(row as HTMLElement).getByText("Failed")).toBeInTheDocument();
    expect(within(row as HTMLElement).getByTestId("suspension-failed-steps")).toHaveTextContent(
      "Failed after 5 retries: Gateway keys",
    );
    expect(within(row as HTMLElement).getByRole("button", { name: "Lift" })).toBeInTheDocument();
  });
});

describe("given an operator without a passkey", () => {
  /** @scenario "The Ops page suspends an account with a reason and a passkey" */
  it("offers no suspend and links to where passkeys are added", () => {
    backend.overview = { hasPasskey: false, suspensions: [] };
    renderSuspensions(<SuspensionsContent />);

    expect(screen.getByTestId("suspension-passkey-required")).toBeInTheDocument();
    expect(screen.queryByTestId("suspension-open-button")).toBeNull();
  });
});

describe("given a Switch off link that names an account", () => {
  /** @scenario "The suspensions page opens the suspend dialog for the account a Switch off link names" */
  it("opens the suspend dialog with the account filled in and looked up, still signed with a passkey", async () => {
    renderSuspensions(<SuspensionsContent suspendUserId="user_sam" />);
    const dialog = await screen.findByRole("alertdialog");

    expect(within(dialog).getByTestId("suspension-user-id-input")).toHaveValue("user_sam");
    expect(await within(dialog).findByTestId("suspension-preview-own")).toHaveTextContent(
      "Sam's org",
    );
    expect(backend.callsTo("decide")).toEqual([]);
  });
});
