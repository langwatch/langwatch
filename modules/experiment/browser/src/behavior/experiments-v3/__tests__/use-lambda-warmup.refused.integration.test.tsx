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

// The client stand-in offers only the imperative call, whose failure no mutation cache sees: a
// hook mutation (which the cache answers with a red toast) is absent, so using one fails here.
vi.mock("../../experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({ client: { evaluations: { warmupLambda: { mutate: boundary.warm } } } }),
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
  });

  describe("when the account is refused at the doors that reach the workflow runner", () => {
    /** @scenario "The experiments page keeps working when warming the runner is refused" */
    it("shows no error and stops warming until the page is opened again", async () => {
      const page = renderHook(() => useLambdaWarmup());
      await vi.advanceTimersByTimeAsync(95_000);

      expect(boundary.warmed).toEqual([{ projectId: "project_1", count: 5 }]);

      page.unmount();
      renderHook(() => useLambdaWarmup());
      await vi.advanceTimersByTimeAsync(1_000);

      expect(boundary.warmed).toHaveLength(2);
    });
  });
});
