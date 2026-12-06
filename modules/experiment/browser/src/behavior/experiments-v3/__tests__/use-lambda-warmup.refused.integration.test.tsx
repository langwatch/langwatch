/**
 * @vitest-environment jsdom
 * @see specs/auth/sign-up-screening.feature
 * Warming the runner is refused for an account the runner gate holds (ADR-223): the page shows no
 * error and stops warming until it is opened again.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => {
  const refused = Object.assign(new Error("Your account is being reviewed"), {
    data: { code: "FORBIDDEN", httpStatus: 403 },
  });
  const state = {
    warmed: [] as unknown[],
    showErrorToast: vi.fn(),
    warm: (input: unknown): Promise<unknown> => {
      state.warmed.push(input);
      return Promise.reject(refused);
    },
  };
  return state;
});

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "proj" } }),
}));

// The client stand-in: an imperative call, and a hook mutation whose failure is reported the way
// the application's mutation cache reports one, with a red toast.
vi.mock("../../experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({ client: { evaluations: { warmupLambda: { mutate: boundary.warm } } } }),
    evaluations: {
      warmupLambda: {
        useMutation: () => ({
          mutate: (input: unknown) => {
            boundary.warm(input).catch((error: unknown) => boundary.showErrorToast({ error }));
          },
        }),
      },
    },
  },
}));

import { useLambdaWarmup } from "../use-lambda-warmup.ts";

describe("useLambdaWarmup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    boundary.warmed = [];
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    boundary.showErrorToast.mockReset();
  });

  describe("when the account is refused at the doors that reach the workflow runner", () => {
    /** @scenario "The experiments page keeps working when warming the runner is refused" */
    it("shows no error and stops warming until the page is opened again", async () => {
      const page = renderHook(() => useLambdaWarmup());
      await vi.advanceTimersByTimeAsync(95_000);

      expect(boundary.warmed).toEqual([{ projectId: "project_1", count: 5 }]);
      expect(boundary.showErrorToast).not.toHaveBeenCalled();

      page.unmount();
      renderHook(() => useLambdaWarmup());
      await vi.advanceTimersByTimeAsync(1_000);

      expect(boundary.warmed).toHaveLength(2);
    });
  });
});
