/**
 * @vitest-environment jsdom
 * Spec: specs/analytics/linkedin-signup-conversion.feature
 */
import type { PostHog } from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UI_SIGN_UP_COMPLETED } from "../telemetry/analytics.ts";
import { createBrowserUiAnalytics } from "../telemetry/browser-analytics.ts";
import {
  LINKEDIN_INSIGHT_TAG_SRC,
  LINKEDIN_PARTNER_ID,
  LINKEDIN_SIGN_UP_CONVERSION_ID,
} from "../telemetry/linkedin-insight.ts";

function insightScripts(): HTMLScriptElement[] {
  return [...document.querySelectorAll<HTMLScriptElement>("script")].filter(
    (script) => script.src === LINKEDIN_INSIGHT_TAG_SRC,
  );
}

function analyticsFor({
  isSaaS,
  isDevelopment,
  capture = vi.fn(),
}: {
  isSaaS: boolean;
  isDevelopment: boolean;
  capture?: PostHog["capture"];
}) {
  const posthog: Partial<PostHog> = { capture };
  return createBrowserUiAnalytics({
    isSaaS,
    posthogClient: posthog as PostHog,
    isGtagReady: false,
    isDevelopment,
  });
}

function setGlobalPrivacyControl(value: boolean | undefined) {
  Object.defineProperty(window.navigator, "globalPrivacyControl", {
    value,
    configurable: true,
  });
}

beforeEach(() => {
  vi.spyOn(console, "dir").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const script of insightScripts()) script.remove();
  delete window.lintrk;
  delete window._linkedin_partner_id;
  delete window._linkedin_data_partner_ids;
  setGlobalPrivacyControl(undefined);
  vi.restoreAllMocks();
});

describe("the LinkedIn sign-up conversion", () => {
  describe("given LangWatch cloud in a production build", () => {
    describe("when a sign-up completed event is tracked", () => {
      /** @scenario "A sign-up on LangWatch cloud reports the LinkedIn conversion" */
      it("loads the Insight Tag with the partner id and tracks the conversion once", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });

        expect(insightScripts()).toHaveLength(1);
        expect(insightScripts()[0]?.async).toBe(true);
        expect(window._linkedin_partner_id).toBe(LINKEDIN_PARTNER_ID);
        expect(window._linkedin_data_partner_ids).toEqual([LINKEDIN_PARTNER_ID]);
        expect(window.lintrk?.q).toEqual([
          ["track", { conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID }],
        ]);
      });

      it("hands the conversion to a tag that already loaded instead of loading a second one", () => {
        const lintrk = vi.fn();
        window.lintrk = lintrk;

        analyticsFor({ isSaaS: true, isDevelopment: false }).track({
          ...UI_SIGN_UP_COMPLETED,
          boundary: "onboarding_welcome",
        });

        expect(lintrk).toHaveBeenCalledWith("track", {
          conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID,
        });
        expect(insightScripts()).toHaveLength(0);
      });
    });

    describe("when any other event is tracked", () => {
      /** @scenario "Other events never reach LinkedIn" */
      it("does not load the Insight Tag", () => {
        const analytics = analyticsFor({ isSaaS: true, isDevelopment: false });
        analytics.track({ boundary: "onboarding_welcome.intent", action: "viewed" });
        analytics.track({ name: "signed_in" });
        analytics.track({ name: "sign_up", action: "clicked" });

        expect(insightScripts()).toHaveLength(0);
        expect(window.lintrk).toBeUndefined();
      });
    });

    describe("when the browser sends the Global Privacy Control signal", () => {
      /** @scenario "A browser that asks not to be tracked is never reported" */
      it("does not load the Insight Tag", () => {
        setGlobalPrivacyControl(true);

        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });

        expect(insightScripts()).toHaveLength(0);
        expect(window.lintrk).toBeUndefined();
      });
    });

    describe("when lintrk throws", () => {
      /** @scenario "A LinkedIn tag that fails never breaks the sign-up" */
      it("returns normally and the other destinations still receive the event", () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        window.lintrk = () => {
          throw new Error("insight tag broke");
        };
        const capture = vi.fn();
        const analytics = analyticsFor({ isSaaS: true, isDevelopment: false, capture });

        expect(() => analytics.track({ ...UI_SIGN_UP_COMPLETED })).not.toThrow();
        expect(capture).toHaveBeenCalledWith("completed.sign_up", expect.any(Object));
      });

      /** @scenario "A LinkedIn tag that fails never breaks the sign-up" */
      it("leaves the conversion queued when the Insight Tag script fails to load", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });

        expect(() => insightScripts()[0]?.dispatchEvent(new Event("error"))).not.toThrow();
        expect(window.lintrk?.q).toHaveLength(1);
      });
    });
  });

  describe("given a self-hosted deployment", () => {
    describe("when a sign-up completed event is tracked", () => {
      /** @scenario "A self-hosted deployment never loads the LinkedIn tag" */
      it("does not load the Insight Tag", () => {
        analyticsFor({ isSaaS: false, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });

        expect(insightScripts()).toHaveLength(0);
        expect(window.lintrk).toBeUndefined();
      });
    });
  });

  describe("given LangWatch cloud in a development build", () => {
    describe("when a sign-up completed event is tracked", () => {
      /** @scenario "A development build never loads the LinkedIn tag" */
      it("does not load the Insight Tag", () => {
        analyticsFor({ isSaaS: true, isDevelopment: true }).track({ ...UI_SIGN_UP_COMPLETED });

        expect(insightScripts()).toHaveLength(0);
        expect(window.lintrk).toBeUndefined();
      });
    });
  });
});
