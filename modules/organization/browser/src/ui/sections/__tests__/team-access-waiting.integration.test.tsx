/**
 * @vitest-environment jsdom
 * A member of an organization who sits on none of its teams has nothing to open yet: whom to
 * ask, and Request access, answered by a toast.
 * @see modules/organization/specs/team-access-waiting.feature
 */
import type {
  TeamAccessContacts,
  TeamAccessRequestOutcome,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithOrganizationHost } from "../../../testing.tsx";
import { TeamAccessWaiting } from "../team-access-waiting.tsx";

const state = vi.hoisted(() => ({
  sent: [] as unknown[],
  answer: "sent" as TeamAccessRequestOutcome["outcome"] | "throws",
}));

/** The two seat request hooks the waiting dialog calls. */
type TeamAccessProcedures = {
  teamAccessContacts: { useQuery: () => { data: TeamAccessContacts } };
  requestTeamAccess: {
    useMutation: () => {
      isPending: boolean;
      mutateAsync: (input: unknown) => Promise<TeamAccessRequestOutcome>;
    };
  };
};

vi.mock("../../../behavior/organization-api.ts", () => ({
  api: createApiFixture<{ seatRequest: TeamAccessProcedures }>(
    {
      seatRequest: createApiFixture<TeamAccessProcedures>(
        {
          teamAccessContacts: {
            useQuery: () => ({
              data: {
                supportContact: "Ask #it-help on Slack",
                administrators: [
                  { name: "Ada Admin", email: "ada@acme.example" },
                  { name: "Bo Boss", email: "bo@acme.example" },
                ],
              },
            }),
          },
          requestTeamAccess: {
            useMutation: () => ({
              isPending: false,
              mutateAsync: async (input: unknown) => {
                state.sent.push(input);
                if (state.answer === "throws") throw new Error("internal_error");
                return { outcome: state.answer };
              },
            }),
          },
        },
        "api.seatRequest",
      ),
    },
    "api",
  ),
}));

afterEach(() => {
  cleanup();
  state.sent = [];
  state.answer = "sent";
});

describe("given a signed-in member who has not been added to a team", () => {
  /** @scenario A member without team access sees what they are waiting for */
  it("names their organization and offers checking again, going home or signing out", () => {
    const onCheckAccess = vi.fn();
    const { host } = renderWithOrganizationHost(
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
    const { host } = renderWithOrganizationHost(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} showsHomeLink={false} />,
    );

    const contacts = screen.getByTestId("team-access-contacts");
    expect(within(contacts).getByText(/Ask #it-help on Slack/)).toBeInTheDocument();
    expect(
      within(contacts).getByText(/Ada Admin \(ada@acme\.example\), Bo Boss \(bo@acme\.example\)/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back to home" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    expect(state.sent).toEqual([{ organizationId: "org-1" }]);
    await waitFor(() =>
      expect(host.successes).toEqual([expect.objectContaining({ title: "Access requested" })]),
    );
    expect(host.navigations).toEqual([]);
    expect(screen.getByRole("dialog", { name: "Waiting for team access" })).toBeInTheDocument();
  });

  it("says the admins were told earlier when the member already asked today", async () => {
    state.answer = "already_sent";
    const { host } = renderWithOrganizationHost(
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
    state.answer = "pending";
    const { host } = renderWithOrganizationHost(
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
    state.answer = "throws";
    const { host } = renderWithOrganizationHost(
      <TeamAccessWaiting organizationName="Acme" onCheckAccess={vi.fn()} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));
    await waitFor(() =>
      expect(host.failures).toEqual([
        expect.objectContaining({ fallbackTitle: "Couldn't send your request" }),
      ]),
    );

    state.answer = "not_delivered";
    await userEvent.click(screen.getByRole("button", { name: "Request access" }));
    await waitFor(() => expect(host.failures).toHaveLength(2));
    expect(state.sent).toHaveLength(2);
  });
});

describe("given a member who followed a link to a project they cannot open", () => {
  /** @scenario "A project link the member cannot open explains the refusal" */
  it("names the project, says it is not open to them or does not exist, and offers the ask", () => {
    renderWithOrganizationHost(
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
    expect(screen.getByTestId("team-access-contacts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request access" })).toBeEnabled();
  });

  /** @scenario "A request from a project link names that project to the administrators" */
  it("sends the project it could not open with the request", async () => {
    renderWithOrganizationHost(
      <TeamAccessWaiting
        organizationName="Acme"
        projectSlug="billing-bot"
        onCheckAccess={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Request access" }));

    expect(state.sent).toEqual([{ organizationId: "org-1", projectSlug: "billing-bot" }]);
  });

  /** @scenario "A project request after today's mail says that project was not named" */
  it("says the admins were told today, but not about this project", async () => {
    state.answer = "already_sent_without_project";
    const { host } = renderWithOrganizationHost(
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
