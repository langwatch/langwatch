/**
 * @vitest-environment jsdom
 * User detail page: claims about unavailable breakdowns (same rule as team detail page).
 */
import { cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACTOR = "ada@acme.test";

const harness = vi.hoisted(() => ({
  rows: [] as unknown[],
  workspace: null as unknown,
  privacy: undefined as unknown,
}));

vi.mock("../../../../behavior/governance-api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof governanceApiModule>()),
  api: {
    activityMonitor: {
      spendByUser: {
        useQuery: () => ({
          data: harness.rows,
          isLoading: false,
          error: null,
        }),
      },
    },
    governance: {
      resolveActorPersonalProject: {
        useQuery: () => ({ data: harness.workspace, isLoading: false, error: null }),
      },
    },
    project: {
      personalPrivacy: { useQuery: () => ({ data: harness.privacy, isError: false }) },
    },
  },
}));

import type * as governanceApiModule from "../../../../behavior/governance-api.ts";
import { fakeGovernanceHost, renderWithGovernanceHost } from "../../../../testing.tsx";
import UserDetailPage from "../governance-user.screen.tsx";

const renderPage = () =>
  renderWithGovernanceHost(<UserDetailPage />, {
    host: fakeGovernanceHost({
      params: { id: ACTOR },
      permissions: ["governance:view", "activityMonitor:view"],
    }),
  });

beforeEach(() => {
  harness.workspace = null;
  harness.privacy = undefined;
  harness.rows = [
    {
      actor: ACTOR,
      spendUsd: 4.25,
      requests: 118,
      lastActivityIso: new Date().toISOString(),
      mostUsedTarget: "gpt-5-mini",
    },
  ];
});

afterEach(() => {
  cleanup();
});

describe("given a person with spend in the window", () => {
  /** @scenario "The person page names the breakdowns it does not have yet" */
  it("says the deeper breakdowns are not available yet", () => {
    renderPage();

    expect(screen.getByRole("heading", { name: ACTOR })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Per-day spend trend and per-model breakdown for this user are not available yet.",
      ),
    ).toBeInTheDocument();
  });

  /** @scenario "The person page names the breakdowns it does not have yet" */
  it("never describes them as arriving in a follow-up", () => {
    renderPage();

    const shown = document.body.textContent ?? "";
    // The guard: prove the page rendered before asserting these absences.
    expect(shown).toContain(ACTOR);
    // Our release plan is not something a reader can act on.
    for (const plan of [/follow-up/i, /will land here/i]) {
      expect(shown).not.toMatch(plan);
    }
  });
});

describe("given a person with no spend in the window", () => {
  it("shows who they are above an empty state that says where spend will appear", () => {
    harness.rows = [];
    renderPage();

    expect(screen.getByRole("link", { name: "People" })).toBeInTheDocument();
    expect(screen.getByText("No spend yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Spend appears here once this person uses a governed AI tool or virtual key.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View all people" })).toBeInTheDocument();
    expect(screen.getAllByText(ACTOR).length).toBeGreaterThan(0);
  });
});

describe("given a person with a personal project", () => {
  const LINK = "View Ada's personal workspace →";
  const PRIVATE = "Their personal project is private. Spend is still counted here.";
  const open = { areAdminsClosedOut: false, isClosed: false };
  const closed = { areAdminsClosedOut: true, isClosed: true };

  beforeEach(() => {
    harness.workspace = {
      userId: "ada",
      displayName: "Ada",
      teamId: "team-ada",
      projectId: "project-ada",
      projectSlug: "personal-ada",
    };
  });

  const spendShown = () => {
    expect(screen.getByText("$4.25")).toBeInTheDocument();
    expect(screen.getByText("118")).toBeInTheDocument();
  };

  /** @scenario "A person's governance page links to their traces for someone who may look inside" */
  it("links to their traces and says each access is recorded", () => {
    harness.privacy = open;
    renderPage();

    spendShown();
    expect(screen.getByRole("link", { name: LINK })).toHaveAttribute(
      "href",
      "/personal-ada/traces",
    );
    expect(document.body.textContent).toContain("Each access is recorded at /settings/audit-log.");
    expect(document.body.textContent).not.toContain("the owner can see it");
    expect(screen.queryByText(PRIVATE)).toBeNull();
  });

  /** @scenario "A person's governance page has no link into a closed project" */
  it.each([["with spend"], ["without spend"]])("has no link when it is closed, %s", (spend) => {
    harness.privacy = closed;
    if (spend === "without spend") harness.rows = [];
    renderPage();

    if (spend === "with spend") spendShown();
    expect(screen.getByText(PRIVATE)).toBeInTheDocument();
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href") ?? "");
    expect(hrefs.filter((href) => href.includes("personal-ada"))).toEqual([]);
  });

  it("shows neither the link nor the sentence while the answer is awaited", () => {
    renderPage();

    expect(screen.queryByRole("link", { name: LINK })).toBeNull();
    expect(screen.queryByText(PRIVATE)).toBeNull();
  });
});
