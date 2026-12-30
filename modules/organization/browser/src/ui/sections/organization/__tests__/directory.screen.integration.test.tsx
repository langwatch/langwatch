/**
 * @vitest-environment jsdom
 * The Directory: the status band above three tabs, each with its count.
 * @see specs/identity/directory-administration.feature
 */
import "@testing-library/jest-dom/vitest";
import type { DirectorySummaryProps } from "@langwatch/enterprise-scim-client";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeOrganizationHost, renderWithOrganizationHost } from "../../../../testing.tsx";
import DirectoryScreen from "../directory.screen.tsx";

const state = vi.hoisted(() => ({
  provenanceFails: false,
  requests: [] as unknown[],
  departments: [] as { id: string; name: string }[],
  twoStepShow: false,
  extraGroups: [] as unknown[],
  counts: "known" as "known" | "zero" | "unknown",
}));

vi.mock("../../../../behavior/use-member-provenance.ts", () => ({
  useMemberProvenance: () => ({
    data: {
      sam: { source: "domain", domain: "acme.com", automatic: true },
      ana: { source: "unknown" },
    },
    isError: false,
    error: null,
    refetch: () => Promise.resolve([]),
  }),
}));

vi.mock("../../../../behavior/organization-api.ts", () => {
  const member = (userId: string, name: string) => ({
    userId,
    role: "MEMBER",
    disabledAt: null,
    user: { id: userId, name, email: `${userId}@acme.com`, image: null, deactivatedAt: null },
  });
  const invite = (id: string, displayStatus: string) => ({
    id,
    email: `${id}@acme.com`,
    inviteCode: `code-${id}`,
    expiration: null,
    displayStatus,
    role: "MEMBER",
    teamIds: "",
    teamAssignments: null,
  });
  const answers: Record<string, unknown> = {
    "organization.getOrganizationWithMembersAndTheirTeams": {
      id: "org-1",
      name: "Acme",
      members: [member("sam", "Sam"), member("ana", "Ana")],
      teams: [],
    },
    "organization.getDirectoryCounts": {
      members: 2,
      openInvites: 2,
      joinRequests: 1,
      groups: 2,
      teams: 0,
      personalWorkspaces: 0,
    },
    "invite.getOrganizationPendingInvites": [
      invite("ivy", "PENDING"),
      invite("ian", "PENDING"),
      invite("old", "ACCEPTED"),
    ],
    "plan.getActivePlan": { type: "ENTERPRISE", free: false, maxMembers: 100 },
    "departments.assignments": { users: [], teams: [], projects: [] },
    "limits.getUsage": { membersCount: 2, membersLiteCount: 0 },
    "joinRequests.pending": [{ joinRequestId: "jr-1" }],
    "group.listAll": [
      {
        id: "g1",
        name: "Engineering",
        scimSource: "okta",
        grants: [
          {
            role: "ADMIN",
            customRoleName: null,
            scopeType: "ORGANIZATION",
            scopeName: "Acme",
            scopeId: "org-1",
          },
        ],
        memberCount: 3,
      },
      { id: "g2", name: "Hand-made", scimSource: null, grants: [], memberCount: 1 },
    ],
    "team.getTeamsWithGrants": [],
  };

  const answerFor = (path: string): unknown => {
    if (path === "organization.getDirectoryCounts" && state.counts === "unknown") return void 0;
    if (path === "organization.getDirectoryCounts" && state.counts === "zero") {
      return {
        members: 0,
        openInvites: 0,
        joinRequests: 0,
        groups: 0,
        teams: 0,
        personalWorkspaces: 0,
      };
    }
    if (path === "departments.list") return state.departments;
    if (path === "group.listAll") return [...(answers[path] as unknown[]), ...state.extraGroups];
    return answers[path] ?? [];
  };
  const endpoint = (path: string) => ({
    useQuery: () =>
      path === "organization.getMemberProvenance" && state.provenanceFails
        ? { data: undefined, isError: true, isLoading: false, refetch: vi.fn() }
        : {
            data: answerFor(path),
            isError: false,
            isLoading: false,
            refetch: vi.fn(),
          },
    useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
    invalidate: vi.fn(),
    fetch: vi.fn(),
  });
  const namespace = (prefix: string): Record<string, unknown> =>
    new Proxy(endpoint(prefix) as Record<string, unknown>, {
      get: (target: Record<string, unknown>, name) => {
        if (name in target) return target[name as string];
        if (typeof name !== "string") return void 0;
        return namespace(prefix ? `${prefix}.${name}` : name);
      },
    }) as Record<string, unknown>;
  const root = namespace("");
  root.useUtils = () => root;
  return { api: root };
});

vi.mock("../../../../behavior/use-join-requests.ts", () => ({
  useJoinRequests: () => ({
    requests: state.requests,
    answeringId: null,
    joining: { domainJoin: "request", joinDomains: [], joinerRole: "MEMBER" },
    savingJoining: false,
    setJoining: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    automaticJoins: [],
  }),
}));

vi.mock("../../../../behavior/use-two-step-requirement.ts", () => ({
  useTwoStepRequirement: () => ({ show: state.twoStepShow, mfaRequired: false, byUser: new Map() }),
}));

vi.mock("../../../../behavior/use-public-env.ts", () => ({
  usePublicEnv: () => ({ data: { HAS_EMAIL_PROVIDER_KEY: true } }),
}));

vi.mock("../../../../behavior/use-required-session.ts", () => ({
  useRequiredSession: () => ({ data: { user: { id: "ana" } } }),
}));

function StatusBand({ organizationId, canReadMembership }: DirectorySummaryProps) {
  return (
    <div data-testid="directory-status-band">
      {organizationId}:{String(canReadMembership)}
    </div>
  );
}

/**
 * jsdom collapses the count's visually hidden space and names the tab "People5"; a browser says
 * "People 5" (design-system content-tabs browser test). So the name is matched either way and
 * the space is asserted where jsdom keeps it, in the tab's text.
 */
function expectCountedTab({ label, count }: { label: string; count?: number }) {
  const written = count === void 0 ? label : `${label} ${count}`;
  const name = count === void 0 ? `^${label}$` : `^${label} ?${count}$`;
  const tab = screen.getByRole("tab", { name: new RegExp(name) });
  expect(tab.textContent).toBe(written);
}

const ADMIN = new Set(["organization:manage", "members:view", "sso:view"]);
const GOVERNANCE_READER = new Set([...ADMIN, "governance:view"]);
const GOVERNANCE_FLAG = "release_ui_ai_governance_enabled";

const renderDirectory = ({
  query = {},
  grants = ADMIN,
  flags,
}: {
  query?: Record<string, string>;
  grants?: ReadonlySet<string>;
  flags?: ReadonlySet<string>;
} = {}) =>
  renderWithOrganizationHost(
    <DirectoryScreen />,
    new FakeOrganizationHost({
      grants,
      query,
      flags,
      isEnterprise: true,
      directorySummary: StatusBand,
    }),
  );

beforeEach(() => {
  state.provenanceFails = false;
  state.requests = [];
  state.departments = [];
  state.twoStepShow = false;
  state.extraGroups = [];
  state.counts = "known";
});

afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

describe("the directory page", () => {
  describe("when an administrator opens it", () => {
    /** @scenario The directory's people tab opens on everybody */
    it("opens the people tab, listing members and invitations together", () => {
      renderDirectory();

      expect(screen.getByRole("heading", { name: "Users" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /People/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText("Sam")).toBeInTheDocument();
      expect(screen.getByTestId("people-cuts")).toHaveTextContent("Everybody");
    });

    /** @scenario A tab that names a count names it the same way as its siblings */
    it("counts everybody on the people tab and every group on the groups tab", () => {
      renderDirectory();

      expectCountedTab({ label: "People", count: 5 });
      expectCountedTab({ label: "Groups", count: 2 });
      expectCountedTab({ label: "Teams & projects", count: 0 });
    });

    /** @scenario A tab that names a count names it the same way as its siblings */
    it("keeps a zero on every tab when nothing is in the directory", () => {
      state.counts = "zero";
      renderDirectory();

      expectCountedTab({ label: "People", count: 0 });
      expectCountedTab({ label: "Groups", count: 0 });
      expectCountedTab({ label: "Teams & projects", count: 0 });
    });

    /** @scenario A tab that names a count names it the same way as its siblings */
    it("names a tab without a number while its count is not known", () => {
      state.counts = "unknown";
      renderDirectory();

      expectCountedTab({ label: "People" });
      expectCountedTab({ label: "Groups" });
      expectCountedTab({ label: "Teams & projects" });
    });

    /** @scenario The tabs name the subjects this page owns */
    it("offers the people, the teams and the groups, and no tab for how people arrive", () => {
      renderDirectory();

      const names = screen.getAllByRole("tab").map((tab) => tab.textContent ?? "");
      expect(names).toHaveLength(3);
      expect(names[0]).toMatch(/^People/);
      expect(names[1]).toMatch(/^Teams/);
      expect(names[2]).toMatch(/^Groups/);
    });

    /** @scenario A reader who may not view governance is offered no departments tab */
    it("offers no departments tab and lands on the people when the address names it", () => {
      renderDirectory({ query: { tab: "departments" } });

      expect(screen.queryByRole("tab", { name: /Departments/ })).not.toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /People/ })).toHaveAttribute("aria-selected", "true");
    });

    /** @scenario The page leads with whether it is working */
    it("draws the directory's status band above the tabs", () => {
      renderDirectory();

      const band = screen.getByTestId("directory-status-band");
      expect(band).toHaveTextContent("org-1:true");
      const tabs = screen.getByRole("tablist");
      expect(band.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("writes the picked tab into the address", async () => {
      const { host } = renderDirectory();

      await userEvent.click(screen.getByRole("tab", { name: /Groups/ }));

      expect(host.queries).toEqual([{ tab: "groups" }]);
    });
  });

  describe("when the address names the groups tab", () => {
    /** @scenario The groups tab holds the hand-made ones as well as the sent ones */
    it("opens on the groups, the sent and the hand-made alike", () => {
      renderDirectory({ query: { tab: "groups" } });

      expect(screen.getByRole("tab", { name: /Groups/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText("Engineering")).toBeInTheDocument();
      expect(screen.getByText("Hand-made")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add a group" })).toBeInTheDocument();
    });

    /** @scenario A directory group is marked in the list */
    it("lists the groups and marks only the one the directory sent", () => {
      renderDirectory({ query: { tab: "groups" } });

      expect(screen.getByTestId("groups-list")).toBeInTheDocument();
      const rows = screen.getAllByTestId("group-row");
      expect(rows).toHaveLength(2);
      const chips = screen.getAllByTestId("group-directory-chip");
      expect(chips).toHaveLength(1);
      expect(rows[0]).toContainElement(chips[0] ?? null);
    });
  });

  describe("when the directory that sent a group names no product", () => {
    beforeEach(() => {
      state.extraGroups = [
        { id: "g3", name: "Protocol-only", scimSource: "scim", grants: [], memberCount: 2 },
      ];
    });

    /** @scenario A directory that names no product is still not called by its protocol */
    it("marks the group as coming from the directory, never under the protocol's name", () => {
      renderDirectory({ query: { tab: "groups" } });

      const row = screen.getAllByTestId("group-row")[2];
      expect(row).toHaveTextContent("Protocol-only");
      expect(row).toContainElement(screen.getAllByTestId("group-directory-chip")[1] ?? null);
      expect(screen.getAllByTestId("group-directory-chip")[1]).toHaveTextContent("Directory");
      expect(row).not.toHaveTextContent(/SCIM/i);
    });
  });

  describe("when the groups tab lists what each group grants", () => {
    /** @scenario The groups the directory sent say what they grant */
    it("names the roles a directory group carries and says so for one that grants nothing", () => {
      renderDirectory({ query: { tab: "groups" } });

      const rows = screen.getAllByTestId("group-row");
      expect(rows[0]).toHaveTextContent("ADMIN");
      expect(rows[1]).toHaveTextContent("No access configured");
    });
  });

  describe("when the organization has departments and its reader may view governance", () => {
    beforeEach(() => {
      state.departments = [
        { id: "dep_eng", name: "Engineering" },
        { id: "dep_sales", name: "Sales" },
      ];
    });

    /** @scenario "The departments tab joins only where there is anything to put on it" */
    it("offers a departments tab carrying how many there are", () => {
      renderDirectory({ grants: GOVERNANCE_READER, flags: new Set([GOVERNANCE_FLAG]) });

      expectCountedTab({ label: "Departments", count: 2 });
    });

    /** @scenario "The departments tab references what Governance manages" */
    it("opens on the departments, which are managed under Governance, when the address names them", () => {
      renderDirectory({
        query: { tab: "departments" },
        grants: GOVERNANCE_READER,
        flags: new Set([GOVERNANCE_FLAG]),
      });

      expect(screen.getByRole("tab", { name: /Departments/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getAllByTestId("department-row")).toHaveLength(2);
      expect(screen.getByRole("link", { name: /manage in governance/i })).toHaveAttribute(
        "href",
        "/governance/people",
      );
    });
  });

  describe("when the organization has no departments", () => {
    /** @scenario "The departments tab joins only where there is anything to put on it" */
    it("offers no departments tab even to a reader who may view governance", () => {
      renderDirectory({ grants: GOVERNANCE_READER, flags: new Set([GOVERNANCE_FLAG]) });

      expect(screen.queryByRole("tab", { name: /Departments/ })).not.toBeInTheDocument();
    });
  });

  describe("when the sign-in rules are switched on for the organization", () => {
    /**
     * @scenario "The rules are not on the page about the people they admit"
     * @scenario "Who may join is asked beside the connection whose domains it reads"
     */
    it("draws neither the who-may-join policy nor the second-factor requirement on any tab", () => {
      state.twoStepShow = true;

      const queries: Record<string, string>[] = [{}, { tab: "teams" }, { tab: "groups" }];
      for (const query of queries) {
        renderDirectory({ query });

        expect(screen.queryByTestId("join-policy-card")).not.toBeInTheDocument();
        expect(screen.queryByTestId("organization-policy")).not.toBeInTheDocument();
        expect(screen.queryByTestId("two-step-requirement-card")).not.toBeInTheDocument();
        cleanup();
      }
    });
  });

  describe("when the address names a tab the page does not have", () => {
    it("falls back to the people", () => {
      renderDirectory({ query: { tab: "provisioning" } });

      expect(screen.getByRole("tab", { name: /People/ })).toHaveAttribute("aria-selected", "true");
    });
  });

  describe("when the reader may see single sign-on only", () => {
    /** @scenario A reader without the directory view is told which permission it takes */
    it("says which permission the page takes, and draws no tab", () => {
      renderDirectory({ grants: new Set(["sso:view"]) });

      expect(screen.getByText(/members:view/)).toBeInTheDocument();
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    });
  });

  describe("when a member who cannot manage the organization opens it", () => {
    /** @scenario A member who cannot manage the organization reads only the people */
    it("offers the people tab alone and no invite", () => {
      renderDirectory({ grants: new Set(["members:view", "organization:view"]) });

      const tabs = screen.getAllByRole("tab");
      expect(tabs).toHaveLength(1);
      expect(tabs[0]?.textContent).toMatch(/^People/);
      expect(screen.queryByRole("button", { name: /Invite people/ })).not.toBeInTheDocument();
      expect(screen.getAllByTestId("member-row").length).toBeGreaterThan(0);
    });
  });
});
