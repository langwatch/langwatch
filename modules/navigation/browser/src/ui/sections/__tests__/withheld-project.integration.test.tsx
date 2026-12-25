/**
 * @vitest-environment jsdom
 * The sidebar and quick search beside a personal project that is closed to the reader.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ProjectPersonalPrivacy } from "@langwatch/project-contract";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => {
  const state = {
    privacy: { data: undefined, isError: false } as { data: unknown; isError: boolean },
    asked: [] as string[],
  };
  /** A query that notes itself only when it would be sent. */
  const query = (name: string) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
      if (options?.enabled !== false) state.asked.push(name);
      return { data: undefined, isLoading: false, isError: false };
    },
  });
  return { state, query };
});

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    featureFlag: { isEnabledForEachOrganization: { useQuery: () => ({}) } },
    annotation: { getPendingItemsCount: server.query("annotation.getPendingItemsCount") },
    workflow: {
      hasStandalone: server.query("workflow.hasStandalone"),
      getAll: server.query("workflow.getAll"),
    },
    agents: { getAll: server.query("agents.getAll") },
    boards: { listInOrganization: server.query("boards.listInOrganization") },
    project: { personalPrivacy: { useQuery: () => server.state.privacy } },
  },
}));
vi.mock("@langwatch/prompt-client", () => ({
  promptClient: { prompts: { getAllPromptsForProject: server.query("prompts.getAll") } },
}));
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: { dataset: { getAll: server.query("dataset.getAll") } },
}));
vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: { evaluators: { getAll: server.query("evaluators.getAll") } },
}));

import { useCommandSearch } from "../../../features/command-bar/behavior/use-command-search.ts";
import { type StubNavigationReadings, WithStubNavigationHost } from "../../../testing.tsx";
import { MainMenuSections } from "../main-menu.tsx";

const EVERY_READ = [
  "agents.getAll",
  "annotation.getPendingItemsCount",
  "dataset.getAll",
  "evaluators.getAll",
  "prompts.getAll",
  "workflow.getAll",
  "workflow.hasStandalone",
];
const CLOSED: ProjectPersonalPrivacy = { areAdminsClosedOut: true, isClosed: true };
const OPEN: ProjectPersonalPrivacy = { areAdminsClosedOut: false, isClosed: false };

const project = { id: "project_olive", slug: "personal-olive", name: "Personal Workspace" };
const team = {
  id: "team_olive",
  name: "Olive",
  isPersonal: true,
  ownerUserId: "olive",
  members: [{ userId: "olive" }],
  projects: [project],
};
const organization = { id: "org_1", name: "Acme", teams: [team] };
const ADAM: StubNavigationReadings = {
  isLoading: false,
  pathname: "/personal-olive/traces",
  currentUserId: "adam",
  organizationRole: "ADMIN",
  organization,
  organizations: [organization],
  project,
  team,
};

function OpenQuickSearch() {
  useCommandSearch("", true);
  return null;
}

/** What the bars ask of the project, each read once, with quick search open. */
function readsOf(readings: StubNavigationReadings = {}) {
  renderWithDesignSystem(
    <WithStubNavigationHost readings={{ ...ADAM, ...readings }}>
      <MainMenuSections showExpanded />
      <OpenQuickSearch />
    </WithStubNavigationHost>,
  );
  return [...new Set(server.state.asked)].toSorted();
}

beforeEach(() => {
  localStorage.clear();
  server.state.privacy = { data: undefined, isError: false };
  server.state.asked = [];
});
afterEach(() => cleanup());

describe("given somebody else's personal project in view", () => {
  /** @scenario "PP50d The bars around a closed project's page ask for nothing of it" */
  it("asks for nothing of it while the answer is awaited", () => {
    expect(readsOf()).toEqual([]);
  });

  /** @scenario "PP50d The bars around a closed project's page ask for nothing of it" */
  it("asks for nothing of it once it is closed to the reader", () => {
    server.state.privacy = { data: CLOSED, isError: false };

    expect(readsOf()).toEqual([]);
  });

  /** @scenario "PP50d The bars around a closed project's page ask for nothing of it" */
  it("asks as on any project with overseer access on", () => {
    server.state.privacy = { data: OPEN, isError: false };

    expect(readsOf()).toEqual(EVERY_READ);
  });
});

describe("given the owner in their own personal project", () => {
  it("asks at once, without waiting for an answer about privacy", () => {
    expect(readsOf({ currentUserId: "olive", organizationRole: "MEMBER" })).toEqual(EVERY_READ);
  });
});
