/**
 * @vitest-environment jsdom
 * Somebody else's personal project: private when closed to the reader, under a banner when not.
 * Spec: specs/ai-gateway/governance/admin-trace-access.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ProjectPersonalPrivacy } from "@langwatch/project-contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type StubNavigationReadings, WithStubNavigationHost } from "../../../testing.tsx";
import { ShellPageBody } from "../shell-page-body.tsx";

const server = vi.hoisted(() => ({
  privacy: { data: undefined, isError: false } as { data: unknown; isError: boolean },
  asked: [] as unknown[],
  record: vi.fn(),
}));

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    limits: { getUsage: { useQuery: () => ({ data: undefined }) } },
    user: { getSsoStatus: { useQuery: () => ({ data: undefined }) } },
    governance: {
      recordWorkspaceView: { useMutation: () => ({ mutate: server.record, isPending: false }) },
    },
    project: {
      personalPrivacy: {
        useQuery: (input: unknown) => {
          server.asked.push(input);
          return server.privacy;
        },
      },
    },
  },
}));

const STATES = {
  open: { areAdminsClosedOut: false, isClosed: false },
  closed: { areAdminsClosedOut: true, isClosed: true },
} satisfies Record<string, ProjectPersonalPrivacy>;

const project = { id: "project_olive", slug: "personal-olive", name: "Personal Workspace" };
const team = {
  id: "team_olive",
  name: "Olive",
  isPersonal: true,
  ownerUserId: "olive",
  members: [{ userId: "olive" }],
  projects: [project],
};
const ADAM: StubNavigationReadings = {
  isLoading: false,
  pathname: "/personal-olive/traces",
  currentUserId: "adam",
  organizationRole: "ADMIN",
  organization: { id: "org_1", name: "Acme", teams: [team] },
  project,
  team,
};

/** Counts its own mounts: a closed page must never mount, since mounting is what asks for data. */
const mounted = vi.fn();
function Page() {
  mounted();
  return <p>the heron lands at noon</p>;
}

function draw(readings: StubNavigationReadings = {}) {
  return renderWithDesignSystem(
    <WithStubNavigationHost readings={{ ...ADAM, ...readings }}>
      <ShellPageBody>
        <Page />
      </ShellPageBody>
    </WithStubNavigationHost>,
  );
}

const answer = (state: keyof typeof STATES) => {
  server.privacy = { data: STATES[state], isError: false };
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  localStorage.clear();
  server.privacy = { data: undefined, isError: false };
  server.asked = [];
  server.record.mockClear();
  mounted.mockClear();
});
afterEach(() => cleanup());

describe("given a personal project closed to the reader", () => {
  /** @scenario "The page of a closed project says that it is private" */
  it("draws nothing of it while the answer is awaited", () => {
    draw();

    expect(mounted).not.toHaveBeenCalled();
    expect(text()).not.toContain("This is not your data");
    expect(server.record).not.toHaveBeenCalled();
    expect(server.asked[0]).toEqual({ organizationId: "org_1", projectId: "project_olive" });
  });

  /** @scenario "The page of a closed project says that it is private" */
  /** @scenario "PP24b Someone refused in a closed organisation is told the project is private" */
  it("says that it is private, with no banner, no view row and no page", () => {
    answer("closed");
    draw();

    expect(screen.getByRole("heading", { name: "This project is private" })).toBeInTheDocument();
    expect(screen.getByText("Only its owner can see what's inside.")).toBeInTheDocument();
    expect(mounted).not.toHaveBeenCalled();
    expect(text()).not.toContain("This is not your data");
    expect(server.record).not.toHaveBeenCalled();
  });
});

describe("given an admin inside somebody else's personal project", () => {
  /** @scenario "The banner is drawn over another person's personal project" */
  it("draws the page under a banner that says what a look is", () => {
    answer("open");
    draw();

    expect(mounted).toHaveBeenCalled();
    expect(
      screen.getByText("You're looking at a personal project: Olive. This is not your data."),
    ).toBeInTheDocument();
    expect(text()).toContain(
      "You can look, but not change anything. The owner can see that you looked.",
    );
    expect(text()).not.toContain("audit log");
    expect(
      screen.getByRole("link", { name: "Exit and return to governance bird's-eye" }),
    ).toHaveAttribute("href", "/governance");
  });

  /** @scenario "Dismissing the banner makes it one line and never hides it" */
  it("keeps one line after a dismiss", () => {
    answer("open");
    draw();
    fireEvent.click(screen.getByRole("button", { name: /dismiss|close/i }));

    expect(screen.getByText("You're looking at a personal project: Olive.")).toBeInTheDocument();
    expect(text()).not.toContain("The owner can see");
    expect(text()).not.toContain("audit log");
    expect(
      screen.getByRole("link", { name: "Exit and return to governance bird's-eye" }),
    ).toBeInTheDocument();
  });

  /** @scenario "Opening a member's personal project writes the browser's view row" */
  it("records the view once", () => {
    answer("open");
    const { rerender } = draw();
    rerender(
      <WithStubNavigationHost readings={ADAM}>
        <ShellPageBody>
          <Page />
        </ShellPageBody>
      </WithStubNavigationHost>,
    );

    expect(server.record.mock.calls).toEqual([
      [
        {
          organizationId: "org_1",
          targetTeamId: "team_olive",
          kind: "personal",
          workspaceLabel: "Olive",
        },
      ],
    ]);
  });

  /** @scenario "The banner claims nothing it cannot know" */
  it.each([
    ["the answer cannot be read", { data: undefined, isError: true }, team],
    [
      "no owner is on record",
      { data: STATES.open, isError: false },
      { ...team, ownerUserId: null },
    ],
    [
      "a grant lets the reader in while overseer access is off",
      { data: { areAdminsClosedOut: true, isClosed: false }, isError: false },
      team,
    ],
  ])("keeps the page and only names the project when %s", (_case, privacy, shownTeam) => {
    server.privacy = privacy;
    draw({ team: shownTeam });

    expect(mounted).toHaveBeenCalled();
    expect(screen.getByText("You're looking at a personal project: Olive.")).toBeInTheDocument();
    expect(text()).not.toContain("You can look, but not change anything");
    expect(text()).not.toContain("The owner can see");
  });
});

describe("given a page that is not inside somebody else's personal project", () => {
  /** @scenario "The banner stays inside the project, and off the owner's own" */
  it.each([
    ["settings", { pathname: "/settings/members" }],
    ["the owner's own project", { currentUserId: "olive", organizationRole: "MEMBER" }],
  ] satisfies [string, StubNavigationReadings][])(
    "draws %s at once and asks nothing",
    (_page, readings) => {
      draw(readings);

      expect(mounted).toHaveBeenCalled();
      expect(server.asked).toEqual([]);
      expect(text()).not.toContain("This is not your data");
      expect(server.record).not.toHaveBeenCalled();
    },
  );
});
