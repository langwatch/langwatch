/**
 * @vitest-environment jsdom
 * Spec: specs/model-providers/scope-filter.feature
 */

import type * as actualModule from "@langwatch/design-system/scope-filter";
import type * as InstantEvalClientModule from "@langwatch/instant-eval-client";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MODEL_PROVIDER_SCOPE_QUERY_KEY } from "../../../model/model-provider-host.ts";
import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";

const { mockState } = vi.hoisted(() => ({
  mockState: { providers: [] as Record<string, unknown>[] },
}));

// The Default models section asks the judge preview flag; off here.
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

// The Instant Evals section reads through Instant Eval's own client; not answered yet here.
vi.mock("@langwatch/instant-eval-client", async (importOriginal) => ({
  ...(await importOriginal<typeof InstantEvalClientModule>()),
  instantEvalClient: {
    useUtils: () => ({}),
    instantEval: { access: { useQuery: () => ({ data: undefined, isLoading: true }) } },
  },
}));

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  modelProviderApi: {
    // Not answered yet: LangWatch Instant (preview) stays offered, as before the read lands.
    instantEval: { access: { useQuery: () => ({ data: undefined, isLoading: true }) } },
    useUtils: () => ({
      organization: { getAll: { invalidate: vi.fn() } },
      modelProvider: { invalidate: vi.fn() },
    }),
    modelProvider: {
      listAllForOrganizationForFrontend: {
        useQuery: () => ({ data: mockState.providers, isLoading: false, refetch: vi.fn() }),
      },
      listAllForProjectForFrontend: {
        useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
      },
      delete: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      testConnection: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }) },
      getDefaultModelsForProject: { useQuery: () => ({ data: void 0, isLoading: true }) },
      // The Codex post-connect ask is mounted at page level (its own drawer
      // closes before the question can be asked), and it reads the resolved
      // Langy default to decide whether the question is already answered. It
      // renders nothing until a sign-in queues one, but the read happens on
      // every render, so leaving this out fails the whole file on a TypeError.
      getResolvedDefault: { useQuery: () => ({ data: void 0, isLoading: false }) },
      codexApplyCodingDefaults: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      deleteDefaultModelsConfig: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
    },
  },
}));

// The picker itself is the design system's and has its own suite; what
// this file is about is what the SCREEN does with the value it hands back, so
// the menu is replaced by two buttons that call `onChange` directly.
vi.mock("@langwatch/design-system/scope-filter", async () => {
  const actual = await vi.importActual<typeof actualModule>(
    "@langwatch/design-system/scope-filter",
  );
  return {
    ...actual,
    ScopeFilter: ({ onChange }: { onChange: (next: unknown) => void }) => (
      <div>
        <button
          data-testid="filter-all"
          aria-label="Filter all"
          onClick={() => onChange({ kind: "all" })}
        />
        <button
          data-testid="filter-team-1"
          aria-label="Filter team 1"
          onClick={() =>
            onChange({
              kind: "specific",
              scopeType: "TEAM",
              scopeId: "team-1",
              name: "Platform",
            })
          }
        />
      </div>
    ),
  };
});

vi.mock("@langwatch/design-system/page-layout", () => ({
  PageLayout: {
    Header: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Heading: ({ children }: { children?: ReactNode }) => <h1>{children}</h1>,
    HeaderButton: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
  },
}));

const { default: ModelProvidersScreen } = await import("../model-providers-screen.tsx");

const AVAILABLE = {
  organization: { id: "org-1", name: "ACME" },
  teams: [{ id: "team-1", name: "Platform" }],
  projects: [{ id: "proj-1", name: "Web App", teamId: "team-1" }],
};

const ORG_ROW = {
  id: "mp-org",
  provider: "openai",
  name: "Org OpenAI",
  enabled: true,
  scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
};

const OTHER_TEAM_ROW = {
  id: "mp-other",
  provider: "anthropic",
  name: "Other Team Anthropic",
  enabled: true,
  scopes: [{ scopeType: "TEAM", scopeId: "team-2" }],
};

function hostAt(query: Record<string, string | undefined>) {
  return new FakeModelProviderHost({
    scope: {
      organizationId: "org-1",
      teamId: "team-1",
      projectId: "proj-1",
      projectSlug: "web-app",
    },
    availableScopes: AVAILABLE,
    query,
  });
}

describe("given the Model Providers screen's scope filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.providers = [ORG_ROW, OTHER_TEAM_ROW];
  });

  afterEach(() => cleanup());

  describe("when the address carries no scope", () => {
    /** @scenario "The default view shows every provider I have access to across scopes" */
    it("shows every row the reader can see", () => {
      renderWithModelProviderHost(<ModelProvidersScreen />, hostAt({}));

      expect(screen.getByText("Org OpenAI")).toBeTruthy();
      expect(screen.getByText("Other Team Anthropic")).toBeTruthy();
    });
  });

  describe("when the address names a team", () => {
    it("narrows the table to that branch of the org tree, parents included", () => {
      renderWithModelProviderHost(
        <ModelProvidersScreen />,
        hostAt({ [MODEL_PROVIDER_SCOPE_QUERY_KEY]: "TEAM:team-1" }),
      );

      // The organization row is a parent of the picked team and stays; the other
      // team's row is on a different branch and goes.
      expect(screen.getByText("Org OpenAI")).toBeTruthy();
      expect(screen.queryByText("Other Team Anthropic")).toBeNull();
    });
  });

  describe("when the address names a scope the reader can no longer see", () => {
    it("reads as everything rather than rendering an empty table for a stale link", () => {
      renderWithModelProviderHost(
        <ModelProvidersScreen />,
        hostAt({ [MODEL_PROVIDER_SCOPE_QUERY_KEY]: "TEAM:team-deleted" }),
      );

      expect(screen.getByText("Org OpenAI")).toBeTruthy();
      expect(screen.getByText("Other Team Anthropic")).toBeTruthy();
    });
  });

  describe("when the reader picks a scope", () => {
    it("writes it to the address rather than holding it in state", () => {
      const host = hostAt({ existing: "kept" });
      renderWithModelProviderHost(<ModelProvidersScreen />, host);

      fireEvent.click(screen.getByTestId("filter-team-1"));

      expect(host.queryWrites).toEqual([
        { existing: "kept", [MODEL_PROVIDER_SCOPE_QUERY_KEY]: "TEAM:team-1" },
      ]);
    });

    it("clears the key rather than writing an empty one when the pick is everything", () => {
      const host = hostAt({ existing: "kept", [MODEL_PROVIDER_SCOPE_QUERY_KEY]: "TEAM:team-1" });
      renderWithModelProviderHost(<ModelProvidersScreen />, host);

      fireEvent.click(screen.getByTestId("filter-all"));

      expect(host.queryWrites).toEqual([
        { existing: "kept", [MODEL_PROVIDER_SCOPE_QUERY_KEY]: void 0 },
      ]);
    });
  });
});
