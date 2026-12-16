import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
/**
 * @vitest-environment jsdom
 * A member of an organization who sits on none of its teams has nothing to open yet: whom to
 * ask, and Request access, answered by a toast.
 * @see modules/organization/specs/team-access-waiting.feature
 */
import type { TeamAccessRequestOutcome } from "@langwatch/organization-contract";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithOrganizationHost } from "../../../testing.tsx";
import { TeamAccessWaiting } from "../team-access-waiting.tsx";

/** The seat request procedures as the wire reaches them. */
const backend = {
  sent: [] as unknown[],
  answer: "sent" as TeamAccessRequestOutcome["outcome"] | "throws",
  respond: async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    if (path === "seatRequest.teamAccessContacts") {
      return {
        supportContact: "Ask #it-help on Slack",
        administrators: [
          { name: "Ada Admin", email: "ada@acme.example" },
          { name: "Bo Boss", email: "bo@acme.example" },
        ],
      };
    }
    if (path === "seatRequest.requestTeamAccess") {
      backend.sent.push(input);
      if (backend.answer === "throws") throw new UiProcedureRefusal("internal_error", 500);
      return { outcome: backend.answer };
    }
    throw new Error(`the dialog called ${path}, which this backend does not answer`);
  },
};

const renderWaiting = (element: ReactElement) =>
  renderWithOrganizationHost(element, void 0, { answer: backend.respond });

afterEach(() => {
  cleanup();
  backend.sent = [];
  backend.answer = "sent";
});

describe("given a signed-in member who has not been added to a team", () => {
  /** @scenario A member without team access sees what they are waiting for */
  it("names their organization and offers checking again, going home or signing out", () => {
    const onCheckAccess = vi.fn();
    const { host } = renderWaiting(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={onCheckAccess} />,
    );

    expect(screen.getByRole("dialog", { name: "Waiting for team access" })).toBeInTheDocument();
    expect(screen.getByText(/signed in to Acme/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");

    fireEvent.click(screen.getByRole("button", { name: "Check access" }));
    expect(onCheckAccess).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(host.signedOut).toBe(true);
  });

  /** @scenario "The waiting page shows whom to ask and confirms the request with a toast" */
  it("shows whom to ask and toasts that the admins were told, staying on the page", async () => {
    const { host } = renderWaiting(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} showsHomeLink={false} />,
    );

    const contacts = await screen.findByTestId("team-access-contacts");
    expect(within(contacts).getByText(/Ask #it-help on Slack/)).toBeInTheDocument();
    expect(
      within(contacts).getByText(/Ada Admin \(ada@acme\.example\), Bo Boss \(bo@acme\.example\)/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back to home" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() => expect(backend.sent).toEqual([{ organizationId: "org-1" }]));
    await waitFor(() =>
      expect(host.successes).toEqual([expect.objectContaining({ title: "Access requested" })]),
    );
    expect(host.navigations).toEqual([]);
    expect(screen.getByRole("dialog", { name: "Waiting for team access" })).toBeInTheDocument();
  });

  it("says the admins were told earlier when the member already asked today", async () => {
    backend.answer = "already_sent";
    const { host } = renderWaiting(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() =>
      expect(host.successes).toEqual([
        expect.objectContaining({ title: "Already requested today" }),
      ]),
    );
  });

  /** @scenario "A request still sending answers that it is pending, not that it failed" */
  it("says the request is still sending, with no error", async () => {
    backend.answer = "pending";
    const { host } = renderWaiting(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() =>
      expect(host.successes).toEqual([
        expect.objectContaining({ title: "Your request is still sending" }),
      ]),
    );
    expect(host.failures).toEqual([]);
  });

  /** @scenario "A request that failed shows an error toast and keeps the button" */
  it("toasts an error and keeps Request access for another press", async () => {
    backend.answer = "throws";
    const { host } = renderWaiting(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));
    await waitFor(() =>
      expect(host.failures).toEqual([
        expect.objectContaining({ fallbackTitle: "Couldn't send your request" }),
      ]),
    );

    backend.answer = "not_delivered";
    await userEvent.click(screen.getByRole("button", { name: "Request access" }));
    await waitFor(() => expect(host.failures).toHaveLength(2));
    expect(backend.sent).toHaveLength(2);
  });
});

describe("given a member who followed a link to a project they cannot open", () => {
  /** @scenario "A project link the member cannot open explains the refusal" */
  it("names the project, says it is not open to them or does not exist, and offers the ask", async () => {
    renderWaiting(
      <TeamAccessWaiting
        organizationName="Acme"
        projectSlug="billing-bot"
        onCheckAccess={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("dialog", { name: "You don't have access to this project" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/“billing-bot” is not open to you, or it does not exist/),
    ).toBeInTheDocument();
    expect(await screen.findByTestId("team-access-contacts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request access" })).toBeEnabled();
  });

  /** @scenario "A request from a project link names that project to the administrators" */
  it("sends the project it could not open with the request", async () => {
    renderWaiting(
      <TeamAccessWaiting
        organizationName="Acme"
        projectSlug="billing-bot"
        onCheckAccess={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() =>
      expect(backend.sent).toEqual([{ organizationId: "org-1", projectSlug: "billing-bot" }]),
    );
  });

  /** @scenario "A project request after today's mail says that project was not named" */
  it("says the admins were told today, but not about this project", async () => {
    backend.answer = "already_sent_without_project";
    const { host } = renderWaiting(
      <TeamAccessWaiting
        organizationName="Acme"
        projectSlug="billing-bot"
        onCheckAccess={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    await waitFor(() =>
      expect(host.successes).toEqual([
        expect.objectContaining({
          title: "Already requested today",
          description: expect.stringContaining("not about “billing-bot”"),
        }),
      ]),
    );
  });
});
