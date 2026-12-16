/**
 * @vitest-environment jsdom
 * The approval page for a CLI login that reaches every organization: what it reaches, narrowing
 * it, and the one-organization page an older CLI still gets.
 * Spec: specs/ai-gateway/governance/cli-login-organizations.feature
 */

import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { nowInstant } from "@langwatch/time";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { apiKeyApi } from "../../../behavior/api-key-api.ts";
import type { ApiKeyOrganization, CliDeviceCodeLookup } from "../../../model/api-key-host.ts";
import { FakeApiKeyHost, renderWithApiKeyHost } from "../../../testing.tsx";
import CliAuthScreen from "../cli-auth-screen.tsx";
import { ORG_WITH_TEAMS } from "./support/cli-auth-fixtures.ts";

/** The server's answers to the page's own reads; any other read fails the test. */
async function answer({ path }: UiProcedureCall): Promise<unknown> {
  switch (path) {
    case "apiKey.myBindings":
      return [{ scopeType: "ORGANIZATION", scopeId: "org-1", role: "ADMIN" }];
    case "apiKey.grantablePermissions":
      return ["project:view", "traces:view"];
    case "project.getHasFirstMessage":
      return { firstMessage: true };
    default:
      throw new Error(`unexpected read: ${path}`);
  }
}

function renderPage(host: FakeApiKeyHost) {
  return renderWithApiKeyHost(
    <apiKeyApi.Provider client={answeringUiTransport(answer)} queryClient={createUiQueryClient()}>
      <CliAuthScreen />
    </apiKeyApi.Provider>,
    host,
  );
}

const ORGANIZATIONS: ApiKeyOrganization[] = [
  {
    id: "org-lw",
    name: "LangWatch",
    slug: "langwatch",
    role: "ADMIN",
    teams: [
      {
        id: "team-lw",
        name: "Engineering",
        projects: [
          { id: "proj-app", name: "LangWatch App", slug: "langwatch-app" },
          { id: "proj-langy", name: "Langy", slug: "langy" },
          { id: "proj-agg", name: "Everything", slug: "everything", kind: "aggregate" },
        ],
      },
      {
        id: "team-someone",
        name: "Sam's Workspace",
        isPersonal: true,
        ownerUserId: "user-sam",
        projects: [
          {
            id: "proj-sam",
            name: "Sam (personal)",
            slug: "sam",
            isPersonal: true,
            ownerUserId: "user-sam",
          },
        ],
      },
    ],
  },
  {
    id: "org-personal",
    name: "Sam Rivera Personal",
    slug: "sam-personal",
    role: "ADMIN",
    teams: [
      {
        id: "team-personal",
        name: "Coding",
        projects: [{ id: "proj-coding", name: "Coding agents", slug: "coding-agents" }],
      },
    ],
  },
  {
    id: "org-acme",
    name: "ACME",
    slug: "acme",
    role: "MEMBER",
    teams: [
      {
        id: "team-acme",
        name: "Support",
        projects: [{ id: "proj-support", name: "Support agent", slug: "support-agent" }],
      },
    ],
  },
];

function lookupFor({
  multiOrganization,
  management = false,
}: {
  multiOrganization: boolean;
  management?: boolean;
}): CliDeviceCodeLookup {
  return {
    outcome: "pending",
    userCode: "WDJB-MJHT",
    status: "pending",
    expiresAt: nowInstant().epochMilliseconds + 10 * 60_000,
    credentialType: "device_session",
    management,
    client: null,
    multiOrganization,
    createdAt: nowInstant().epochMilliseconds,
    requesterAddress: "203.0.113.7",
    requesterCountry: "NL",
  };
}

function multiOrgHost(
  options: { management?: boolean; organizations?: ApiKeyOrganization[] } = {},
) {
  return new FakeApiKeyHost({
    query: { user_code: "WDJB-MJHT" },
    organizations: options.organizations ?? ORGANIZATIONS,
    scope: { organizationId: "org-lw", organizationName: "LangWatch" },
    lookup: lookupFor({ multiOrganization: true, management: options.management }),
    approve: {
      outcome: "ok",
      organizations: [
        { id: "org-lw", name: "LangWatch", slug: "langwatch" },
        { id: "org-personal", name: "Sam Rivera Personal", slug: "sam-personal" },
        { id: "org-acme", name: "ACME", slug: "acme" },
      ],
    },
  });
}

async function openApproval({
  user,
  host,
}: {
  user: ReturnType<typeof userEvent.setup>;
  host: FakeApiKeyHost;
}) {
  renderPage(host);
  await user.click(await screen.findByRole("button", { name: "Confirm" }));
  return screen.findByTestId("cli-login-reach-card");
}

afterEach(() => cleanup());

describe("given a code from a CLI that reaches every organization", () => {
  describe("when he opens the approval page", () => {
    /** @scenario "The approval page says what the login will reach" */
    it("says the login reaches all his organizations, that his role decides, and offers Change", async () => {
      const user = userEvent.setup();
      const card = await openApproval({ user, host: multiOrgHost() });

      expect(within(card).getByText("All your organizations")).toBeInTheDocument();
      expect(
        within(card).getByText(
          "3 today, and any you join later. Your role in each one decides what it can do.",
        ),
      ).toBeInTheDocument();
      for (const name of ["LangWatch", "Sam Rivera Personal", "ACME"]) {
        expect(within(card).getByText(name)).toBeInTheDocument();
      }
      expect(
        within(card).getByText("What your role allows in each organization"),
      ).toBeInTheDocument();
      expect(within(card).getByText("Until you log out or revoke it")).toBeInTheDocument();
      expect(within(card).getByRole("button", { name: "Change" })).toBeInTheDocument();
      expect(screen.queryByText("What the CLI can access")).toBeNull();
    });

    it("still asks for the code check before showing what the login reaches", async () => {
      renderPage(multiOrgHost());
      expect(await screen.findByRole("button", { name: "Confirm" })).toBeInTheDocument();
      expect(screen.queryByTestId("cli-login-reach-card")).toBeNull();
    });

    it("says management reaches only where he is an admin when the CLI asked for it", async () => {
      const user = userEvent.setup();
      const card = await openApproval({ user, host: multiOrgHost({ management: true }) });
      expect(
        within(card).getByText("Includes managing teams, members and keys where you are an admin."),
      ).toBeInTheDocument();
    });
  });

  describe("when AI governance is off in one of his organizations", () => {
    /** @scenario "A login reaches only organizations with governance" */
    it("leaves it out of the login and says so, and does not offer to pick it", async () => {
      const user = userEvent.setup();
      const organizations = ORGANIZATIONS.map((organization) =>
        organization.id === "org-acme"
          ? { ...organization, governanceEnabled: false }
          : organization,
      );
      const card = await openApproval({ user, host: multiOrgHost({ organizations }) });

      expect(within(card).getByText(/^2 today, and any you join later\./)).toHaveTextContent(
        "Leaves out ACME, where AI governance is off.",
      );
      expect(within(card).queryByText("ACME")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Change" }));
      const picker = await screen.findByTestId("cli-login-reach-picker");
      await user.click(within(picker).getByRole("radio", { name: "Only some organizations" }));
      expect(within(picker).getByRole("checkbox", { name: "LangWatch" })).toBeInTheDocument();
      expect(within(picker).queryByRole("checkbox", { name: "ACME" })).toBeNull();
    });
  });

  describe("when he approves without changing anything", () => {
    it("sends a reach of all with the organization the page is in as home, and says what it reaches", async () => {
      const user = userEvent.setup();
      const host = multiOrgHost();
      await openApproval({ user, host });
      await user.click(screen.getByRole("button", { name: "Approve" }));

      expect(host.approvals).toEqual([
        { userCode: "WDJB-MJHT", organizationId: "org-lw", reach: { kind: "all" } },
      ]);
      expect(await screen.findByText("You're logged in")).toBeInTheDocument();
      expect(
        screen.getByText(/This login reaches LangWatch, Sam Rivera Personal and ACME\./),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/You can close this tab and go back to your terminal\./),
      ).toBeInTheDocument();
    });
  });

  describe("when he clicks Change", () => {
    /** @scenario "The approval page lets him narrow the login to organizations or projects" */
    it("offers the three choices and sends the organizations he ticked", async () => {
      const user = userEvent.setup();
      const host = multiOrgHost();
      await openApproval({ user, host });
      await user.click(screen.getByRole("button", { name: "Change" }));

      const picker = await screen.findByTestId("cli-login-reach-picker");
      expect(within(picker).getByText("What this login reaches")).toBeInTheDocument();
      expect(within(picker).getByRole("radio", { name: "All your organizations" })).toBeChecked();
      within(picker).getByRole("radio", { name: "Only some organizations" });
      within(picker).getByRole("radio", { name: "Only some projects" });

      await user.click(within(picker).getByRole("radio", { name: "Only some organizations" }));
      const done = within(picker).getByRole("button", { name: "Done" });
      expect(done).toBeDisabled();
      expect(within(picker).getByText("Member")).toBeInTheDocument();

      await user.click(within(picker).getByRole("checkbox", { name: "LangWatch" }));
      await user.click(within(picker).getByRole("checkbox", { name: "Sam Rivera Personal" }));
      await user.click(done);

      const card = await screen.findByTestId("cli-login-reach-card");
      expect(within(card).getByText("2 organizations")).toBeInTheDocument();
      expect(
        within(card).getByText(
          "LangWatch and Sam Rivera Personal. Nothing else, even after you join more.",
        ),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Approve" }));
      expect(host.approvals).toEqual([
        {
          userCode: "WDJB-MJHT",
          organizationId: "org-lw",
          reach: { kind: "organizations", organizationIds: ["org-lw", "org-personal"] },
        },
      ]);
    });

    /** @scenario "The approval page lets him narrow the login to organizations or projects" */
    it("sends the projects he ticked across organizations, never another person's or an aggregate", async () => {
      const user = userEvent.setup();
      const host = multiOrgHost();
      await openApproval({ user, host });
      await user.click(screen.getByRole("button", { name: "Change" }));
      const picker = await screen.findByTestId("cli-login-reach-picker");
      await user.click(within(picker).getByRole("radio", { name: "Only some projects" }));

      expect(within(picker).queryByRole("checkbox", { name: "Sam (personal)" })).toBeNull();
      expect(within(picker).queryByRole("checkbox", { name: "Everything" })).toBeNull();

      await user.click(within(picker).getByRole("checkbox", { name: "Langy" }));
      await user.click(within(picker).getByRole("checkbox", { name: "Support agent" }));
      const langwatch = within(picker).getByRole("checkbox", { name: "LangWatch" });
      expect(langwatch).toBePartiallyChecked();
      await user.click(within(picker).getByRole("button", { name: "Done" }));

      const card = await screen.findByTestId("cli-login-reach-card");
      expect(within(card).getByText("2 projects in 2 organizations")).toBeInTheDocument();
      expect(
        within(card).getByText(
          "LangWatch / langy and ACME / support-agent. Nothing else, even after you join more.",
        ),
      ).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Approve" }));
      expect(host.approvals).toEqual([
        {
          userCode: "WDJB-MJHT",
          organizationId: "org-lw",
          reach: { kind: "projects", projectIds: ["proj-langy", "proj-support"] },
        },
      ]);
      expect(
        await screen.findByText(
          /This login reaches LangWatch \/ langy and ACME \/ support-agent\./,
        ),
      ).toBeInTheDocument();
    });

    it("keeps the login as it was when he cancels", async () => {
      const user = userEvent.setup();
      await openApproval({ user, host: multiOrgHost() });
      await user.click(screen.getByRole("button", { name: "Change" }));
      const picker = await screen.findByTestId("cli-login-reach-picker");
      await user.click(within(picker).getByRole("radio", { name: "Only some organizations" }));
      await user.click(within(picker).getByRole("checkbox", { name: "ACME" }));
      await user.click(within(picker).getByRole("button", { name: "Cancel" }));

      const card = await screen.findByTestId("cli-login-reach-card");
      expect(within(card).getByText("All your organizations")).toBeInTheDocument();
    });

    it("makes ACME the home when the login reaches only ACME", async () => {
      const user = userEvent.setup();
      const host = multiOrgHost();
      await openApproval({ user, host });
      await user.click(screen.getByRole("button", { name: "Change" }));
      const picker = await screen.findByTestId("cli-login-reach-picker");
      await user.click(within(picker).getByRole("radio", { name: "Only some organizations" }));
      await user.click(within(picker).getByRole("checkbox", { name: "ACME" }));
      await user.click(within(picker).getByRole("button", { name: "Done" }));
      await user.click(await screen.findByRole("button", { name: "Approve" }));

      expect(host.approvals[0]?.organizationId).toBe("org-acme");
    });

    it("does not offer projects for a login that asked for management", async () => {
      const user = userEvent.setup();
      await openApproval({ user, host: multiOrgHost({ management: true }) });
      await user.click(screen.getByRole("button", { name: "Change" }));
      const picker = await screen.findByTestId("cli-login-reach-picker");
      expect(within(picker).getByRole("radio", { name: "Only some projects" })).toBeDisabled();
    });
  });
});

describe("given a code from a CLI that signs in to one organization", () => {
  /** @scenario "An older CLI gets the one-organization approval page" */
  it("asks him to pick one organization and the access, as before", async () => {
    const user = userEvent.setup();
    const host = new FakeApiKeyHost({
      query: { user_code: "WDJB-MJHT" },
      organizations: [...ORG_WITH_TEAMS, { id: "org-2", name: "Globex", teams: [] }],
      lookup: lookupFor({ multiOrganization: false }),
    });
    renderPage(host);
    await user.click(await screen.findByRole("button", { name: "Confirm" }));

    expect(await screen.findByText("What the CLI can access")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Globex" })).toBeInTheDocument();
    expect(screen.queryByTestId("cli-login-reach-card")).toBeNull();
  });
});
