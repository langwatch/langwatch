// @vitest-environment jsdom

import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TurnstileChallenge } from "../src/components/forms/turnstile-challenge.tsx";
import { installFakeTurnstile, renderWithDesignSystem } from "../src/testing/index.tsx";

const SITE_KEY = "1x00000000000000000000AA";
const SCRIPT = 'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]';

afterEach(() => {
  cleanup();
  delete window.turnstile;
  for (const script of document.querySelectorAll(SCRIPT)) script.remove();
});

describe("TurnstileChallenge", () => {
  describe("given Cloudflare's script is on the page", () => {
    /** @scenario "The Turnstile challenge renders Cloudflare's widget and hands back its token" */
    it("renders one widget with the site key, hands back its token and removes it on unmount", async () => {
      const turnstile = installFakeTurnstile();
      const onToken = vi.fn<(token: string) => void>();

      const { unmount } = renderWithDesignSystem(
        <TurnstileChallenge siteKey={SITE_KEY} onToken={onToken} onExpire={() => undefined} />,
      );

      await waitFor(() => expect(onToken).toHaveBeenCalledWith("dummy-token-1"));
      expect(turnstile.widgets).toEqual([{ siteKey: SITE_KEY, removed: false }]);

      unmount();
      expect(turnstile.widgets).toEqual([{ siteKey: SITE_KEY, removed: true }]);
    });
  });

  describe("given Cloudflare's script is not on the page yet", () => {
    /** @scenario "The Turnstile challenge loads Cloudflare's script once" */
    it("asks for the script once, however many challenges render", async () => {
      renderWithDesignSystem(
        <>
          <TurnstileChallenge
            siteKey={SITE_KEY}
            onToken={() => undefined}
            onExpire={() => undefined}
          />
          <TurnstileChallenge
            siteKey={SITE_KEY}
            onToken={() => undefined}
            onExpire={() => undefined}
          />
        </>,
      );

      await waitFor(() => expect(document.querySelectorAll(SCRIPT)).toHaveLength(1));
    });
  });

  describe("given the interaction-only appearance", () => {
    /** @scenario "A Turnstile challenge can stay hidden until Cloudflare asks for an interaction" */
    it("asks Cloudflare for it and reserves no space, where the default reserves the widget's height", async () => {
      const turnstile = installFakeTurnstile();

      const { getAllByTestId } = renderWithDesignSystem(
        <>
          <TurnstileChallenge
            siteKey={SITE_KEY}
            onToken={() => undefined}
            onExpire={() => undefined}
            appearance="interaction-only"
          />
          <TurnstileChallenge
            siteKey={SITE_KEY}
            onToken={() => undefined}
            onExpire={() => undefined}
          />
        </>,
      );

      await waitFor(() => expect(turnstile.widgets).toHaveLength(2));
      expect(turnstile.widgets).toEqual([
        { siteKey: SITE_KEY, removed: false, appearance: "interaction-only" },
        { siteKey: SITE_KEY, removed: false },
      ]);
      const [hidden, shown] = getAllByTestId("turnstile-challenge");
      expect(getComputedStyle(hidden!).minHeight).not.toBe("65px");
      expect(getComputedStyle(shown!).minHeight).toBe("65px");
    });
  });
});
