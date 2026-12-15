/**
 * The seat new directory members land on: a save holds the saved value at once, and a read that
 * failed is said as such with a retry rather than leaving the setting out.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import type { DirectorySeat } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeOrganizationHost } from "../../../../testing.tsx";
import { useDirectorySeat } from "../use-directory-seat.ts";

type SeatValue = { organizationId: string; directorySeat: DirectorySeat };

/** The directory seat procedures and cache the hook reaches. */
type DirectorySeatClient = {
  useUtils: () => {
    organization: { getDirectorySeat: { setData: (input: unknown, value: SeatValue) => void } };
  };
  organization: {
    getDirectorySeat: {
      useQuery: () => { data: SeatValue | undefined; isError: boolean; refetch: () => unknown };
    };
    saveDirectorySeat: {
      useMutation: () => {
        isPending: boolean;
        mutate: (input: SeatValue, options: { onSuccess: () => void }) => void;
      };
    };
  };
};

const state = vi.hoisted(() => ({
  read: { data: undefined as unknown, isError: false },
  cached: [] as unknown[],
  refetches: 0,
}));

vi.mock("@langwatch/api/web", () => ({
  createModuleApi: () =>
    createApiFixture<DirectorySeatClient>({
      useUtils: () => ({
        organization: {
          getDirectorySeat: {
            setData: (input, value) => {
              state.cached.push({ input, value });
            },
          },
        },
      }),
      organization: {
        getDirectorySeat: {
          useQuery: () => ({
            data: state.read.data as SeatValue | undefined,
            isError: state.read.isError,
            refetch: () => {
              state.refetches += 1;
            },
          }),
        },
        saveDirectorySeat: {
          useMutation: () => ({ isPending: false, mutate: (_input, { onSuccess }) => onSuccess() }),
        },
      },
    }),
}));

afterEach(() => {
  cleanup();
  state.read = { data: undefined, isError: false };
  state.cached = [];
  state.refetches = 0;
});

describe("useDirectorySeat", () => {
  describe("when an admin saves Lite", () => {
    /** @scenario "A saved seat for new directory members holds without a reread" */
    it("holds the saved seat in the cache at once", () => {
      state.read = { data: { organizationId: "org-1", directorySeat: "FULL" }, isError: false };
      const { result } = renderHook(() =>
        useDirectorySeat({ host: new FakeOrganizationHost(), organizationId: "org-1" }),
      );

      act(() => result.current.save("LITE"));

      expect(state.cached).toEqual([
        {
          input: { organizationId: "org-1" },
          value: { organizationId: "org-1", directorySeat: "LITE" },
        },
      ]);
    });
  });

  describe("when the setting could not be read", () => {
    /** @scenario "A seat for new directory members that could not be read offers Retry" */
    it("says the read failed and reads it again on retry", () => {
      state.read = { data: undefined, isError: true };
      const { result } = renderHook(() =>
        useDirectorySeat({ host: new FakeOrganizationHost(), organizationId: "org-1" }),
      );

      expect(result.current).toMatchObject({ show: false, loadFailed: true });
      act(() => result.current.retry());
      expect(state.refetches).toBe(1);
    });
  });
});
