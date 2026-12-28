/**
 * @vitest-environment jsdom
 * Who looked inside the reader's own personal project.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PersonalProjectLook } from "../../../behavior/personal-workspace-api.ts";
import { fakePersonalWorkspaceHost, renderWithPersonalWorkspaceHost } from "../../../testing.tsx";

type Reading = { data?: unknown; error?: unknown; isError?: boolean };

const server = vi.hoisted(() => ({
  looks: {} as Reading,
  asked: [] as unknown[],
}));

vi.mock("../../../behavior/personal-workspace-api.ts", () => {
  const api = {
    organization: {
      getPersonalProjectLooks: {
        useQuery: (input: unknown) => {
          server.asked.push(input);
          return { error: null, isError: false, ...server.looks };
        },
      },
    },
  };
  return { personalWorkspaceApi: api, api };
});

import { PersonalProjectLooksCard } from "../personal-project-looks-card.tsx";

const TITLE = "Who looked in your project";
const REFUSAL = { code: "permission_denied", httpStatus: 403 };

function look(overrides: Partial<PersonalProjectLook>): PersonalProjectLook {
  return {
    lookedAt: "2026-12-23T09:00:00.000Z",
    name: "Vera",
    withKey: false,
    byStaff: false,
    ...overrides,
  };
}

const renderCard = () =>
  renderWithPersonalWorkspaceHost(
    <PersonalProjectLooksCard organizationId="org_acme" projectId="project_olive" />,
    { host: fakePersonalWorkspaceHost() },
  );

beforeEach(() => {
  server.looks = { data: { looks: [] } };
  server.asked = [];
});
afterEach(() => cleanup());

describe("given the owner of a personal project", () => {
  /** @scenario "PP60f The card on the owner's own page" */
  it("lists each look with who, how and when, in the order it was given", () => {
    server.looks = {
      data: {
        looks: [
          look({}),
          look({ name: "Ada", withKey: true }),
          look({ name: "Adam", byStaff: true }),
          look({ name: null, byStaff: true }),
          look({ name: null, withKey: true }),
          look({ name: null }),
        ],
      },
    };
    renderCard();

    expect(screen.getByText(TITLE)).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem");
    const who = [
      "Vera",
      "Ada, with a key",
      "LangWatch staff, acting as Adam",
      "LangWatch staff",
      "An API key",
      "Someone with no name on record",
    ];
    expect(rows).toHaveLength(who.length);
    rows.forEach((row, index) => {
      expect(within(row).getByText(who[index]!)).toBeInTheDocument();
      expect(row.textContent).toMatch(/23/);
    });
    expect(server.asked[0]).toEqual({ organizationId: "org_acme", projectId: "project_olive" });
  });

  /** @scenario "PP60f The card on the owner's own page" */
  it("says so when no overseer has looked", () => {
    renderCard();

    expect(screen.getByText("No overseer has looked.")).toBeInTheDocument();
  });

  /** @scenario "PP60f The card on the owner's own page" */
  it("never says that no overseer has looked when the list cannot be read", () => {
    server.looks = { isError: true, error: new Error("network") };
    renderCard();

    expect(screen.getByText(/Couldn't load who looked/)).toBeInTheDocument();
    expect(screen.queryByText("No overseer has looked.")).toBeNull();
  });
});

describe("given a project whose owner is not clear on record", () => {
  /** @scenario "PP60c Only the owner reads the list" */
  it("draws no card once the list is refused", () => {
    server.looks = { isError: true, error: REFUSAL };
    renderCard();

    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
