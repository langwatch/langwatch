// @vitest-environment jsdom

import { BrowserUiFeedback } from "@langwatch/browser-host/feedback";
import { UiErrorToaster } from "@langwatch/browser/error-toaster";
/**
 * The application's error toast: the close button every toast carries, plus
 * the docs page and error id a failure gets through `renderMeta`.
 * UX contract: specs/components/toasts.feature.
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { toaster } from "@langwatch/design-system/toaster";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

beforeEach(() => {
  toaster.remove();
});
afterEach(() => {
  cleanup();
  toaster.remove();
});

function closeTriggerOf(toastEl: HTMLElement): HTMLElement | null {
  return toastEl.querySelector<HTMLElement>('[data-part="close-trigger"]');
}

/** A handled refusal as the boundary serialises it onto a tRPC envelope. */
const TIMED_OUT_SEARCH = {
  data: {
    error: {
      code: "query_timeout",
      httpStatus: 504,
      // The link has to be one the server could really have sent.
      docsUrl: "https://langwatch.ai/docs/support",
      traceId: "trace_123",
    },
  },
};

describe("given the application renders its error toaster", () => {
  beforeEach(() => {
    renderWithDesignSystem(<UiErrorToaster />);
  });

  describe("when a failure is reported through the feedback host service", () => {
    /** @scenario "An error toast keeps its close button and error actions" */
    it("shows the close button, the docs link and the copyable error id", async () => {
      BrowserUiFeedback.create().failed({
        error: TIMED_OUT_SEARCH,
        fallbackTitle: "Couldn't run your search",
      });

      const toastEl = (await screen.findByText("This search took too long")).closest(
        '[data-part="root"]',
      ) as HTMLElement;
      expect(closeTriggerOf(toastEl)).not.toBeNull();
      // jsdom defines `navigator` without a clipboard, so the actions fall back
      // from the "Copy error ID" button to showing the id as selectable text.
      expect(screen.getByText(/trace_123/).textContent).toContain("trace_123");
      expect(screen.getByRole("link", { name: /docs/i }).getAttribute("href")).toBe(
        "https://langwatch.ai/docs/support",
      );
    });
  });

  describe("when the refusal says the account is being reviewed", () => {
    /** @scenario "A held person can email support from the message" */
    it("links the support address to a new email", async () => {
      BrowserUiFeedback.create().failed({
        error: { data: { error: { code: "account_under_review", httpStatus: 403 } } },
        fallbackTitle: "Couldn't create the key",
      });

      const link = await screen.findByRole("link", { name: "support@langwatch.ai" });
      expect(screen.getByText("We're checking your account")).not.toBeNull();
      expect(link.getAttribute("href")).toBe("mailto:support@langwatch.ai");
      expect(link.parentElement?.textContent).toBe(
        "This can take up to a day. You can look around and set things up in the meantime. Questions? Email support@langwatch.ai.",
      );
    });
  });
});
