/**
 * @vitest-environment jsdom
 * The list carries each board's star, scope and last change, the organization's boards apart
 * from the project's, and deletes go through the Dashboards area's own procedure.
 * @see modules/dashboard/specs/dashboards-v2.feature
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listInputs: [] as unknown[],
  own: {
    id: "board-1",
    projectId: "project-1",
    name: "Weekly",
    description: null,
    createdById: "user-1",
    scope: "PROJECT",
    organizationId: null,
    ownerProject: null,
    isStarred: true,
    updatedAt: new Date("2026-01-02"),
  },
  shared: {
    id: "board-9",
    projectId: "project-2",
    name: "Quality",
    description: null,
    createdById: "user-9",
    scope: "ORGANIZATION",
    organizationId: "org-1",
    ownerProject: { id: "project-2", name: "Checkout", slug: "checkout" },
    isStarred: false,
    updatedAt: new Date("2026-01-02"),
  },
  create: { mutate: vi.fn(), error: null },
  rename: { mutate: vi.fn(), isPending: false },
  remove: { mutate: vi.fn(), isPending: false },
  utils: {
    boards: {
      getAll: { invalidate: vi.fn() },
      listStarred: { invalidate: vi.fn() },
      listInOrganization: { invalidate: vi.fn() },
    },
    licenseEnforcement: { checkLimit: { invalidate: vi.fn() } },
  },
  host: {
    project: () => ({ id: "project-1", slug: "acme", name: "Acme", hasFirstMessage: true }),
    organizationId: () => "org-1",
    userId: () => "user-1",
    hasPermission: () => true,
    navigate: vi.fn(),
    failed: vi.fn(),
  },
}));

vi.mock("../../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    useUtils: () => mocks.utils,
    boards: {
      getAll: {
        useQuery: (input: unknown) => {
          mocks.listInputs.push(input);
          return {
            data: [
              { ...mocks.own, order: 0, _count: { graphs: 2 } },
              { ...mocks.shared, order: 0, _count: { graphs: 1 } },
            ],
          };
        },
      },
      // The landing hook sets its `onSuccess` here, so it outlives the page that asked.
      create: {
        useMutation: (options: unknown) => ({
          ...mocks.create,
          mutate: (input: unknown) => mocks.create.mutate(input, options),
        }),
      },
      update: { useMutation: () => mocks.rename },
      delete: { useMutation: () => mocks.remove },
    },
    // Dashboards off for the organization, so the first board is made in the project in view.
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: () => ({ data: { enabledByOrganizationId: {} }, errorUpdateCount: 0 }),
      },
    },
    organization: { getScopeGraph: { useQuery: () => ({ data: undefined, isError: false }) } },
  },
}));

vi.mock("../../../../model/analytics-host.ts", () => ({
  useAnalyticsHost: () => mocks.host,
}));

import { useLandingBoard } from "../use-landing-board.ts";
import { useSavedDashboards } from "../use-saved-dashboards.ts";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("given the project has boards", () => {
  /** @scenario "AC161b Your dashboards: My dashboard first, then the team's unpinned boards by name" */
  it("lists each with its star, scope and last change", () => {
    const { result } = renderHook(() => useSavedDashboards());

    expect(result.current.boards).toEqual([mocks.own]);
  });

  /** @scenario "AC172 Scope: an Organization board is listed in every project of its organization" */
  it("asks for the organization's boards too, and keeps them apart from the project's own", () => {
    const { result } = renderHook(() => useSavedDashboards());

    expect({
      asked: mocks.listInputs.at(-1),
      organizationBoards: result.current.organizationBoards,
    }).toEqual({
      asked: { projectId: "project-1", includeOrganization: true },
      organizationBoards: [mocks.shared],
    });
  });

  /** @scenario "AC199 Split: Dashboards and Analytics Reports each list and open only their own boards" */
  it("asks the Dashboards area's own list, never the Analytics Reports one", () => {
    renderHook(() => useSavedDashboards());

    // The mock answers `boards.getAll` alone; a `dashboards.*` read would throw.
    expect(mocks.listInputs).not.toHaveLength(0);
  });
});

describe("given a member renames or deletes a board", () => {
  /** @scenario "Quick Search follows a dashboard's create, rename and delete at once" */
  it("re-reads the organization's list after each, which Quick Search reads", () => {
    const succeed = (_input: unknown, { onSuccess }: { onSuccess: () => void }) => onSuccess();
    mocks.rename.mutate.mockImplementationOnce(succeed);
    mocks.remove.mutate.mockImplementationOnce(succeed);
    const { invalidate } = mocks.utils.boards.listInOrganization;
    const { result } = renderHook(() => useSavedDashboards());

    act(() => result.current.renameBoard({ dashboardId: "board-1", name: "Monthly" }));
    expect(invalidate).toHaveBeenCalledTimes(1);

    act(() => result.current.deleteBoard({ dashboardId: "board-1", onDeleted: vi.fn() }));
    expect(invalidate).toHaveBeenCalledTimes(2);
  });
});

describe("given a member with no My dashboard opens the Dashboards area", () => {
  /** @scenario "Quick Search follows a dashboard's create, rename and delete at once" */
  it("re-reads the organization's list once their board is made", () => {
    mocks.create.mutate.mockImplementationOnce(
      (input: unknown, { onSuccess }: { onSuccess: (board: unknown, made: unknown) => void }) =>
        onSuccess({ id: "board-10" }, input),
    );

    renderHook(() => useLandingBoard());

    expect(mocks.utils.boards.listInOrganization.invalidate).toHaveBeenCalledTimes(1);
  });
});

describe("given a member deletes a board", () => {
  /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
  it("deletes through the Dashboards area's own procedure, which keeps a Reports board", () => {
    const { result } = renderHook(() => useSavedDashboards());

    act(() => result.current.deleteBoard({ dashboardId: "board-1", onDeleted: vi.fn() }));

    expect(mocks.remove.mutate).toHaveBeenCalledWith(
      { projectId: "project-1", dashboardId: "board-1" },
      expect.anything(),
    );
  });
});
