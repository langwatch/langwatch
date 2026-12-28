/**
 * @vitest-environment jsdom
 * Manage seats waits for a human-check token before its confirm dialog opens; a drawer closed
 * meanwhile must not have the dialog come back when the token arrives (ADR-211 v5).
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useOpenSessionGuard } from "../use-open-session-guard.ts";

/** A step that finishes when the test says so, answering true. */
function deferred() {
  let finish: () => void = () => {};
  const step = () =>
    new Promise<boolean>((resolve) => {
      finish = () => resolve(true);
    });
  return { step, finish: () => finish() };
}

describe("useOpenSessionGuard", () => {
  describe("when the drawer stays open while the step runs", () => {
    it("answers what the step answered", async () => {
      const { result } = renderHook(({ open }) => useOpenSessionGuard(open), {
        initialProps: { open: true },
      });
      const { step, finish } = deferred();

      const answer = result.current(step)();
      finish();

      await expect(answer).resolves.toBe(true);
    });
  });

  describe("when the drawer closes, or closes and opens again, while the step runs", () => {
    /** @scenario "Manage seats opens no confirm dialog for a drawer closed while it waited" */
    it("answers false, so the dialog does not open for a session that ended", async () => {
      const closing = renderHook(({ open }) => useOpenSessionGuard(open), {
        initialProps: { open: true },
      });
      const closed = deferred();
      const afterClose = closing.result.current(closed.step)();
      closing.rerender({ open: false });
      closed.finish();

      const reopening = renderHook(({ open }) => useOpenSessionGuard(open), {
        initialProps: { open: true },
      });
      const reopened = deferred();
      const afterReopen = reopening.result.current(reopened.step)();
      reopening.rerender({ open: false });
      reopening.rerender({ open: true });
      reopened.finish();

      await expect(afterClose).resolves.toBe(false);
      await expect(afterReopen).resolves.toBe(false);
    });
  });
});
