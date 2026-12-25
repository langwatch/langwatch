/**
 * @vitest-environment jsdom
 * The ways to the reader's personal project once the project picker no longer lists it.
 * Spec: modules/navigation/specs/product-switcher-navigation.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const emptyQuery = { data: undefined, isLoading: false };

const ALL_VIEWS = [
  "prompts:view",
  "evaluations:view",
  "workflows:view",
  "experiments:view",
  "scenarios:view",
];
const DASHBOARDS = {
  on: { data: { enabledByOrganizationId: { org_1: true } } },
  off: { data: { enabledByOrganizationId: { org_1: false } } },
  "not known yet": { data: undefined, isLoading: true },
  "not readable": { data: undefined, error: new Error("offline"), errorUpdateCount: 1 },
};

/** What the server answers, and what it was asked about the reader's personal project. */
const server: {
  dashboards: keyof typeof DASHBOARDS;
  hasOwnWorkflow: boolean;
  reads: string[];
} = { dashboards: "on", hasOwnWorkflow: true, reads: [] };

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    project: { personalPrivacy: { useQuery: () => emptyQuery } },
    personalWorkspaceFeatures: { get: { useQuery: () => emptyQuery } },
    featureFlag: {
      isEnabledForEachOrganization: { useQuery: () => DASHBOARDS[server.dashboards] },
    },
    authz: {
      effectivePermissions: {
        useQuery: () => {
          server.reads.push("permissions");
          return { data: undefined, isError: true, error: new Error("offline") };
        },
      },
    },
    agents: { getAll: { useQuery: () => emptyQuery } },
    boards: { listInOrganization: { useQuery: () => emptyQuery } },
    workflow: {
      getAll: { useQuery: () => emptyQuery },
      hasStandalone: {
        useQuery: (_input: { projectId: string }, { enabled }: { enabled: boolean }) => {
          if (!enabled) return emptyQuery;
          server.reads.push("workflows");
          return { data: server.hasOwnWorkflow };
        },
      },
    },
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: { prompts: { getAllPromptsForProject: { useQuery: () => emptyQuery } } },
}));
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: { dataset: { getAll: { useQuery: () => emptyQuery } } },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: { evaluators: { getAll: { useQuery: () => emptyQuery } } },
}));

import { type StubNavigationReadings, WithStubNavigationHost } from "../../../testing.tsx";
import { PersonalSidebarLinks } from "../../../ui/sections/personal-sidebar.tsx";
import { CommandPalette } from "../ui/sections/command-palette.tsx";

const PERSONAL_TEAM = {
  id: "team_personal",
  name: "Ada's Workspace",
  isPersonal: true,
  ownerUserId: "user_1",
  members: [{ userId: "user_1" }],
  projects: [{ id: "project_personal", slug: "personal-ada", name: "Personal", isPersonal: true }],
};
const ORGANIZATION = { id: "org_1", name: "ACME", teams: [PERSONAL_TEAM] };

function renderAt({ readings, element }: { readings: StubNavigationReadings; element: ReactNode }) {
  const navigate = vi.fn();
  renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{
        organization: ORGANIZATION,
        organizations: [ORGANIZATION],
        currentUserId: "user_1",
        openableTeams: [PERSONAL_TEAM],
        ...readings,
      }}
      actions={{ navigate }}
    >
      {element}
    </WithStubNavigationHost>,
  );
  return { navigate };
}

function renderCodingAgents({
  showExpanded = true,
  ...readings
}: StubNavigationReadings & { showExpanded?: boolean } = {}) {
  renderAt({
    readings: {
      pathname: "/coding-agents",
      project: PERSONAL_TEAM.projects[0]!,
      team: PERSONAL_TEAM,
      permissions: ALL_VIEWS,
      ...readings,
    },
    element: <PersonalSidebarLinks showExpanded={showExpanded} />,
  });
}

const agentTesting = (reading: { enabled: boolean; isLoading: boolean }) => ({
  flags: { release_ui_agent_testing_v2_enabled: reading },
});
const link = (name: string) => screen.getByRole("link", { name });
const linkNames = () => screen.getAllByRole("link").map((entry) => entry.textContent?.trim());

afterEach(() => {
  cleanup();
  server.dashboards = "on";
  server.hasOwnWorkflow = true;
  server.reads = [];
});

describe("my personal project, reached from Coding agents", () => {
  /** @scenario With my personal project out of the picker, Coding agents leads to it */
  it("opens at its traces from the Traces entry", () => {
    renderAt({
      readings: { pathname: "/coding-agents" },
      element: <PersonalSidebarLinks showExpanded />,
    });

    expect(screen.getByRole("link", { name: "Traces" })).toHaveAttribute(
      "href",
      "/personal-ada/traces",
    );
  });

  /** @scenario With my personal project out of the picker, Coding agents leads to it */
  it.each(["Prompts", "Workflows", "Experiments", "Simulations"])(
    "opens its %s from Quick Search on that traces page",
    async (page) => {
      const { navigate } = renderAt({
        readings: {
          pathname: "/personal-ada/traces",
          project: PERSONAL_TEAM.projects[0]!,
          team: PERSONAL_TEAM,
        },
        element: (
          <CommandPalette
            surface="dialog"
            active
            query={page.toLowerCase()}
            setQuery={() => undefined}
            onDone={() => undefined}
          />
        ),
      });

      await userEvent.setup().click(await screen.findByText(page));

      expect(navigate).toHaveBeenCalledWith(`/personal-ada/${page.toLowerCase()}`);
    },
  );
});

describe("Build and test in Coding agents", () => {
  describe("given Dashboards is on and I may view all the pages", () => {
    /** @scenario Coding agents lists my personal project's pages under Build and test */
    it("lists the pages after Configure, each opening in my personal project", async () => {
      renderCodingAgents();

      expect(screen.getByText("Build and test")).toBeInTheDocument();
      expect(linkNames().slice(-6)).toEqual([
        "Configure",
        "Prompts",
        "Connected agents",
        "Workflows",
        "Evaluators",
        "Experiments",
      ]);
      expect(link("Prompts")).toHaveAttribute("href", "/personal-ada/prompts");
      expect(link("Connected agents")).toHaveAttribute("href", "/personal-ada/agents");
      expect(link("Workflows")).toHaveAttribute("href", "/personal-ada/workflows");
      expect(link("Evaluators")).toHaveAttribute("href", "/personal-ada/evaluators");
      expect(link("Experiments")).toHaveAttribute("href", "/personal-ada/experiments");

      await userEvent.setup().click(screen.getByRole("button", { name: "Expand Simulations" }));

      expect(await screen.findByRole("link", { name: "Scenarios" })).toHaveAttribute(
        "href",
        "/personal-ada/simulations/scenarios",
      );
      expect(link("Runs")).toHaveAttribute("href", "/personal-ada/simulations");
    });

    /** @scenario Build and test marks the page I am on */
    it.each([
      { page: "Prompts", segment: "prompts" },
      { page: "Connected agents", segment: "agents" },
      { page: "Evaluators", segment: "evaluators" },
    ])(
      "marks only $page as the current page on my personal project's $page",
      ({ page, segment }) => {
        renderCodingAgents({ pathname: `/personal-ada/${segment}` });

        const current = screen
          .getAllByRole("link")
          .filter((entry) => entry.getAttribute("aria-current") === "page")
          .map((entry) => entry.getAttribute("aria-label"));
        expect(current).toEqual([page]);
      },
    );

    /** @scenario Build and test marks the page I am on */
    it("opens Simulations by itself on its Scenarios page", () => {
      renderCodingAgents({ pathname: "/personal-ada/simulations/scenarios" });

      expect(link("Scenarios")).toHaveAttribute("aria-current", "page");
      expect(link("Runs")).not.toHaveAttribute("aria-current");
    });

    /** @scenario The icon column keeps Build and test as named icons */
    it("shows each page as an icon named for it, with no text, in the icon column", () => {
      renderCodingAgents({ showExpanded: false });

      const icons = {
        Prompts: "book-text",
        "Connected agents": "bot",
        Workflows: "workflow",
        Evaluators: "percent",
        Experiments: "flask-conical",
      };
      for (const [page, icon] of Object.entries(icons)) {
        expect(link(page).querySelector(`svg.lucide-${icon}`)).not.toBeNull();
        expect(link(page)).toHaveTextContent("");
      }
      const simulations = screen.getByRole("button", { name: "Expand Simulations" });
      expect(simulations.querySelector("svg.lucide-play")).not.toBeNull();
      expect(screen.queryByText("Build and test")).not.toBeInTheDocument();
    });

    /** @scenario The icon column shows a thin line where a group's heading was */
    it("shows a thin line for the heading, which the Tab key passes by", () => {
      renderCodingAgents({ showExpanded: false });

      expect(screen.getAllByTestId("sidebar-icon-divider")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "Collapse Build and test" })).toHaveAttribute(
        "tabindex",
        "-1",
      );
    });

    /** @scenario The icon column shows a thin line where a group's heading was */
    it("keeps the heading in the Tab order, with no line, in the open menu", () => {
      renderCodingAgents();

      expect(screen.queryByTestId("sidebar-icon-divider")).toBeNull();
      expect(screen.getByRole("button", { name: "Collapse Build and test" })).not.toHaveAttribute(
        "tabindex",
      );
    });

    /** @scenario Build and test goes by the rights the page already holds */
    it("asks for no permissions of its own, so that read failing takes nothing away", () => {
      renderCodingAgents();

      expect(link("Prompts")).toBeInTheDocument();
      expect(server.reads).not.toContain("permissions");
    });
  });

  describe("given my personal project has no workflow of its own", () => {
    /** @scenario Build and test lists Workflows only once my personal project has one */
    it("lists the other pages and no Workflows", () => {
      server.hasOwnWorkflow = false;
      renderCodingAgents();

      expect(link("Connected agents")).toBeInTheDocument();
      expect(link("Evaluators")).toBeInTheDocument();
      expect(screen.queryByText("Workflows")).not.toBeInTheDocument();
    });
  });

  describe("given Agent Testing is on", () => {
    /** @scenario Agent Testing takes the place of Simulations under Build and test */
    it("lists Agent Testing and no Simulations", () => {
      renderCodingAgents(agentTesting({ enabled: true, isLoading: false }));

      expect(link("Agent Testing")).toHaveAttribute("href", "/personal-ada/agent-testing");
      expect(screen.queryByText("Simulations")).not.toBeInTheDocument();
    });
  });

  describe("given Agent Testing is not known yet", () => {
    /** @scenario Agent Testing takes the place of Simulations under Build and test */
    it("lists neither Agent Testing nor Simulations", () => {
      renderCodingAgents(agentTesting({ enabled: false, isLoading: true }));

      expect(link("Prompts")).toBeInTheDocument();
      expect(screen.queryByText("Agent Testing")).not.toBeInTheDocument();
      expect(screen.queryByText("Simulations")).not.toBeInTheDocument();
    });
  });

  describe("given I may not view every page", () => {
    /** @scenario Build and test lists only the pages I may view in my personal project */
    it.each([
      { missing: "prompts:view", hidden: ["Prompts"] },
      { missing: "evaluations:view", hidden: ["Connected agents", "Evaluators"] },
    ])("leaves out $hidden without $missing", ({ missing, hidden }) => {
      renderCodingAgents({ permissions: ALL_VIEWS.filter((held) => held !== missing) });

      const pages = ["Prompts", "Connected agents", "Workflows", "Evaluators", "Experiments"];
      const listed = linkNames().filter((name) => pages.includes(name ?? ""));
      expect(listed).toEqual(pages.filter((page) => !hidden.includes(page)));
    });

    /** @scenario Build and test lists only the pages I may view in my personal project */
    it("draws no section when I may view none of its pages", () => {
      renderCodingAgents({ permissions: [] });

      expect(screen.queryByText("Build and test")).not.toBeInTheDocument();
      expect(link("Configure")).toBeInTheDocument();
    });
  });

  describe("given Dashboards is not known to be on", () => {
    /** @scenario Coding agents has no Build and test while Dashboards is off */
    it.each(["off", "not known yet", "not readable"] as const)(
      "keeps the sidebar as it was and reads nothing for it, Dashboards %s",
      (dashboards) => {
        server.dashboards = dashboards;
        renderCodingAgents();

        expect(linkNames()).toEqual([
          "My Usage",
          "Traces",
          "Sessions",
          "Pull Requests",
          "Configure",
        ]);
        expect(screen.queryByText("Build and test")).not.toBeInTheDocument();
        expect(server.reads).toEqual([]);
      },
    );
  });
});
