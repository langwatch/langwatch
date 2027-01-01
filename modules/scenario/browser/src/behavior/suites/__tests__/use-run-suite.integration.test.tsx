/**
 * Integration test for issue #3363 (founder follow-up on PR #3983).
 * @vitest-environment jsdom
 * @see specs/features/suites/quick-run-stay-in-place.feature (AC8)
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted captures + spies — declared before any import touches the module
// ---------------------------------------------------------------------------

/**
 * Capture the onSuccess handler registered by useRunSuite on
 * api.suites.run.useMutation so the test can invoke it with a fake result.
 */
const capturedRunOnSuccess = vi.hoisted(
  () =>
    ({
      current: null,
    }) as {
      current: ((result: any, variables: { id: string; batchRunId?: string }) => void) | null;
    },
);

/** Spy on toaster.create so we can assert on the toast config (incl. action). */
const mockToasterCreate = vi.hoisted(() => vi.fn());

const mockOpenDrawer = vi.hoisted(() => vi.fn());

vi.mock("../../scenario-api.ts", () => ({
  api: {
    useUtils: () => ({}),
    suites: {
      run: {
        useMutation: (opts: {
          onSuccess?: (result: any, variables: any) => void;
          onError?: (err: any, variables: any) => void;
        }) => {
          capturedRunOnSuccess.current = opts.onSuccess ?? null;
          return { mutate: vi.fn(), isPending: false };
        },
      },
    },
  },
}));

vi.mock("@langwatch/scenario-client", () => ({
  scenarioClient: {
    useUtils: () => ({
      scenarios: {
        getSuiteRunData: { invalidate: vi.fn() },
      },
    }),
    scenarios: {
      getAll: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
    },
  },
}));

// The hook imports toaster from "@langwatch/design-system/toaster" -> ~/components/ui/toaster.
vi.mock("@langwatch/design-system/toaster", () => ({
  toaster: {
    create: (args: unknown) => mockToasterCreate(args),
  },
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    openDrawer: mockOpenDrawer,
  }),
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project_1", slug: "test-project" },
  }),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Mirrors the hook's success result shape (suite.router run -> service.run). */
const successResult = {
  scheduled: true,
  jobCount: 1,
  batchRunId: "batch_x",
  skippedArchived: undefined,
};

async function renderUseRunSuite(options?: { onViewRun?: (suiteId: string) => void }) {
  const { useRunSuite } = await import("../use-run-suite.ts");
  return renderHook(() => useRunSuite(options));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("useRunSuite View run toast action (#3363 founder follow-up)", () => {
  afterEach(() => {
    vi.clearAllMocks();
    capturedRunOnSuccess.current = null;
  });

  describe("given an onViewRun option is provided", () => {
    describe("when a run is scheduled with no archived items skipped", () => {
      it("shows a success toast carrying a View run action", async () => {
        await renderUseRunSuite({ onViewRun: vi.fn() });

        expect(capturedRunOnSuccess.current).not.toBeNull();
        capturedRunOnSuccess.current!(successResult, { id: "suite_target" });

        expect(mockToasterCreate).toHaveBeenCalled();
        const [toastArg] = mockToasterCreate.mock.calls[0]!;
        expect(toastArg).toMatchObject({
          type: "success",
          action: expect.objectContaining({ label: "View run" }),
        });
      });

      it("gives the success toast a description so the action has a body above it", async () => {
        await renderUseRunSuite({ onViewRun: vi.fn() });
        expect(capturedRunOnSuccess.current).not.toBeNull();
        capturedRunOnSuccess.current!(successResult, { id: "suite_target" });
        const [toastArg] = mockToasterCreate.mock.calls[0]!;
        expect(toastArg.type).toBe("success");
        expect(toastArg.description).toEqual(expect.any(String));
        expect(toastArg.description.trim()).not.toBe("");
      });

      it("delegates the View run action to onViewRun with the scheduled suite id", async () => {
        const onViewRun = vi.fn();
        await renderUseRunSuite({ onViewRun });

        expect(capturedRunOnSuccess.current).not.toBeNull();
        capturedRunOnSuccess.current!(successResult, { id: "suite_target" });

        const [toastArg] = mockToasterCreate.mock.calls[0]!;
        // Invoke the action wired onto the toast.
        toastArg.action.onClick();

        expect(onViewRun).toHaveBeenCalledWith("suite_target");
      });
    });
  });

  describe("given no onViewRun option is provided", () => {
    describe("when a run is scheduled with no archived items skipped", () => {
      it("shows a success toast with no action", async () => {
        await renderUseRunSuite();

        expect(capturedRunOnSuccess.current).not.toBeNull();
        capturedRunOnSuccess.current!(successResult, { id: "suite_target" });

        expect(mockToasterCreate).toHaveBeenCalled();
        const [toastArg] = mockToasterCreate.mock.calls[0]!;
        expect(toastArg.type).toBe("success");
        expect(toastArg.action).toBeUndefined();
      });
    });
  });
});
