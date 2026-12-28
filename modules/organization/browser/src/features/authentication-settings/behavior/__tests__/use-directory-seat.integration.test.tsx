/**
 * The seat new directory members land on: a save holds the saved value at once, and a read that
 * failed is said as such with a retry rather than leaving the setting out.
 * @see specs/licensing/seat-limit-at-provisioning.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import type { DirectorySeat } from "@langwatch/organization-contract";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { organizationApi } from "../../../../behavior/organization-api.ts";
import { FakeOrganizationHost } from "../../../../testing.tsx";
import { useDirectorySeat } from "../use-directory-seat.ts";

/** The organization's directory seat procedures as the wire reaches them. */
class DirectorySeatBackend {
  stored: DirectorySeat = "FULL";
  calls: UiProcedureCall[] = [];
  refuseReads = false;
  /** Holds every read until released; the read answers the seat as it was when asked. */
  heldRead: Promise<void> | null = null;

  readonly answer = async (call: UiProcedureCall): Promise<unknown> => {
    this.calls.push(call);
    if (call.path === "organization.getDirectorySeat") {
      if (this.refuseReads) throw new UiProcedureRefusal("forbidden", 403);
      const asked = this.stored;
      await this.heldRead;
      return { organizationId: "org-1", directorySeat: asked };
    }
    if (call.path === "organization.saveDirectorySeat") {
      const { directorySeat } = call.input as { directorySeat: DirectorySeat };
      this.stored = directorySeat;
      return { organizationId: "org-1", directorySeat };
    }
    throw new Error(`the hook called ${call.path}, which this backend does not answer`);
  };

  callsTo(procedure: "getDirectorySeat" | "saveDirectorySeat") {
    return this.calls.filter((call) => call.path === `organization.${procedure}`);
  }
}

let backend: DirectorySeatBackend;

beforeEach(() => {
  backend = new DirectorySeatBackend();
});

afterEach(() => {
  cleanup();
});

function renderSeatHook() {
  const client = answeringUiTransport(backend.answer);
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <organizationApi.Provider client={client} queryClient={queryClient}>
      {children}
    </organizationApi.Provider>
  );
  return renderHook(
    () => useDirectorySeat({ host: new FakeOrganizationHost(), organizationId: "org-1" }),
    { wrapper },
  );
}

describe("useDirectorySeat", () => {
  describe("when an admin saves Lite", () => {
    /** @scenario "A saved seat for new directory members holds without a reread" */
    it("sends the save and holds the saved seat at once, with no reread", async () => {
      const { result } = renderSeatHook();
      await waitFor(() => expect(result.current.show).toBe(true));
      expect(result.current.directorySeat).toBe("FULL");

      act(() => result.current.save("LITE"));

      await waitFor(() => expect(result.current.directorySeat).toBe("LITE"));
      expect(backend.callsTo("saveDirectorySeat").map((call) => call.input)).toEqual([
        { organizationId: "org-1", directorySeat: "LITE" },
      ]);
      expect(backend.callsTo("getDirectorySeat")).toHaveLength(1);
    });

    /** @scenario "A saved seat for new directory members holds without a reread" */
    it("keeps the saved seat when a later reread fails", async () => {
      const { result } = renderSeatHook();
      await waitFor(() => expect(result.current.show).toBe(true));
      act(() => result.current.save("LITE"));
      await waitFor(() => expect(result.current.directorySeat).toBe("LITE"));

      backend.refuseReads = true;
      act(() => result.current.retry());

      await waitFor(() => expect(backend.callsTo("getDirectorySeat")).toHaveLength(2));
      await waitFor(() => expect(result.current.loadFailed).toBe(false));
      expect(result.current).toMatchObject({ show: true, directorySeat: "LITE" });
    });
  });

  describe("when a read begun before the save answers after it", () => {
    /** @scenario "A saved seat for new directory members holds without a reread" */
    it("never lets that read's older Full replace the saved Lite", async () => {
      const { result } = renderSeatHook();
      await waitFor(() => expect(result.current.show).toBe(true));
      let releaseRead = () => {};
      backend.heldRead = new Promise((resolve) => {
        releaseRead = resolve;
      });

      act(() => result.current.retry());
      await waitFor(() => expect(backend.callsTo("getDirectorySeat")).toHaveLength(2));
      act(() => result.current.save("LITE"));
      await waitFor(() => expect(result.current.directorySeat).toBe("LITE"));
      await act(async () => {
        releaseRead();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(result.current.directorySeat).toBe("LITE");
    });
  });

  describe("when the setting could not be read", () => {
    /** @scenario "A seat for new directory members that could not be read offers Retry" */
    it("says the read failed and reads it again on retry", async () => {
      backend.refuseReads = true;
      const { result } = renderSeatHook();

      await waitFor(() => expect(result.current.loadFailed).toBe(true));
      expect(result.current.show).toBe(false);
      backend.refuseReads = false;
      act(() => result.current.retry());

      await waitFor(() => expect(result.current.show).toBe(true));
      expect(backend.callsTo("getDirectorySeat")).toHaveLength(2);
    });
  });
});
