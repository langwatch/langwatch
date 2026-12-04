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
  LINKEDIN_PENDING_SIGN_UP_KEY,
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

const CONVERSION = [
  "track",
  expect.objectContaining({ conversion_id: LINKEDIN_SIGN_UP_CONVERSION_ID }),
];

/** What the loaded tag does with each queued call: LinkedIn answers, the tag reports back. */
function answerQueued({ isSent }: { isSent: boolean }) {
  for (const [, options] of (window.lintrk?.q ?? []) as [
    string,
    { commandCallback?: (ok: boolean) => void },
  ][]) {
    options.commandCallback?.(isSent);
  }
}

function pendingAttempts(): number | undefined {
  const raw = window.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY);
  return raw === null ? undefined : (JSON.parse(raw) as { attempts: number }).attempts;
}

/** A conversion an earlier page left unsent. */
function leavePending({ eventId = "evt_earlier" }: { eventId?: string } = {}) {
  window.sessionStorage.setItem(
    LINKEDIN_PENDING_SIGN_UP_KEY,
    JSON.stringify({ attempts: 1, eventId }),
  );
}

/** The `event_id` of every conversion handed to lintrk on this page. */
function queuedEventIds(): unknown[] {
  return ((window.lintrk?.q ?? []) as [string, { event_id?: unknown }][]).map(
    ([, options]) => options.event_id,
  );
}

/** What a hard redirect does to the page: the tag never loads and the next page starts empty. */
function changePage() {
  for (const script of insightScripts()) script.remove();
  delete window.lintrk;
}

afterEach(() => {
  for (const script of insightScripts()) script.remove();
  window.sessionStorage.clear();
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
        expect(window.lintrk?.q).toEqual([CONVERSION]);
      });

      it("hands the conversion to a tag that already loaded instead of loading a second one", () => {
        const lintrk = vi.fn(
          (_command: string, options?: { commandCallback?: (ok: boolean) => void }) =>
            options?.commandCallback?.(true),
        );
        window.lintrk = lintrk;

        analyticsFor({ isSaaS: true, isDevelopment: false }).track({
          ...UI_SIGN_UP_COMPLETED,
          boundary: "onboarding_welcome",
        });

        expect(lintrk).toHaveBeenCalledWith(...CONVERSION);
        expect(insightScripts()).toHaveLength(0);
        expect(window.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY)).toBeNull();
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

  describe("given a sign-up that changes the page before the Insight Tag loads", () => {
    describe("when the next page in the same tab starts", () => {
      /** @scenario "A sign-up followed at once by a page change still reports the conversion" */
      it("tracks the conversion again and forgets it once LinkedIn has answered", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });
        expect(pendingAttempts()).toBe(1);
        changePage();

        analyticsFor({ isSaaS: true, isDevelopment: false });

        expect(insightScripts()).toHaveLength(1);
        expect(window.lintrk?.q).toEqual([CONVERSION]);
        answerQueued({ isSent: true });
        expect(window.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY)).toBeNull();

        changePage();
        analyticsFor({ isSaaS: true, isDevelopment: false });
        expect(insightScripts()).toHaveLength(0);
      });

      it("leaves nothing pending when LinkedIn answers before the page changes", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });
        answerQueued({ isSent: true });

        expect(window.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY)).toBeNull();
      });

      it("keeps the conversion for the next page when LinkedIn's answer fails", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });
        insightScripts()[0]?.dispatchEvent(new Event("load"));
        answerQueued({ isSent: false });

        expect(pendingAttempts()).toBe(1);
      });
    });

    describe("when the Insight Tag never loads", () => {
      /** @scenario "A conversion the Insight Tag never sends is given up after three page loads" */
      it("stops loading the tag after three pages have tried", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });
        for (const attempt of [2, 3]) {
          changePage();
          analyticsFor({ isSaaS: true, isDevelopment: false });
          expect(insightScripts()).toHaveLength(1);
          expect(pendingAttempts()).toBe(attempt);
        }

        changePage();
        analyticsFor({ isSaaS: true, isDevelopment: false });

        expect(insightScripts()).toHaveLength(0);
        expect(window.sessionStorage.getItem(LINKEDIN_PENDING_SIGN_UP_KEY)).toBeNull();
      });
    });

    describe("when LinkedIn counted the conversion but its answer was cut off by the page change", () => {
      /** @scenario "Every try of one sign-up carries the same event id, so LinkedIn counts it once" */
      it("sends the retry with the event id of the first try", () => {
        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });
        const [firstEventId] = queuedEventIds();
        expect(firstEventId).toEqual(expect.any(String));
        expect(firstEventId).not.toBe("");

        for (const _attempt of [2, 3]) {
          changePage();
          analyticsFor({ isSaaS: true, isDevelopment: false });
          expect(queuedEventIds()).toEqual([firstEventId]);
        }
      });

      /** @scenario "Every try of one sign-up carries the same event id, so LinkedIn counts it once" */
      it("resumes with the event id an earlier page stored", () => {
        leavePending({ eventId: "evt_earlier" });

        analyticsFor({ isSaaS: true, isDevelopment: false });

        expect(queuedEventIds()).toEqual(["evt_earlier"]);
        expect(pendingAttempts()).toBe(2);
      });

      it("gives a later sign-up in the same tab its own event id", () => {
        const analytics = analyticsFor({ isSaaS: true, isDevelopment: false });
        analytics.track({ ...UI_SIGN_UP_COMPLETED });
        answerQueued({ isSent: true });
        const [firstEventId] = queuedEventIds();
        changePage();

        analyticsFor({ isSaaS: true, isDevelopment: false }).track({ ...UI_SIGN_UP_COMPLETED });

        const [secondEventId] = queuedEventIds();
        expect(secondEventId).toEqual(expect.any(String));
        expect(secondEventId).not.toBe(firstEventId);
      });

      it("resumes a bare count a previous build stored, with a fresh event id", () => {
        window.sessionStorage.setItem(LINKEDIN_PENDING_SIGN_UP_KEY, "1");

        analyticsFor({ isSaaS: true, isDevelopment: false });

        expect(queuedEventIds()).toEqual([expect.any(String)]);
        expect(pendingAttempts()).toBe(2);
      });

      it("does not resume a stored value it cannot read", () => {
        window.sessionStorage.setItem(LINKEDIN_PENDING_SIGN_UP_KEY, "not json");

        analyticsFor({ isSaaS: true, isDevelopment: false });

        expect(insightScripts()).toHaveLength(0);
        expect(window.lintrk).toBeUndefined();
      });
    });

    describe("when the tag throws on the next page", () => {
      /** @scenario "A LinkedIn tag that fails never breaks the sign-up" */
      it("still composes the analytics and tracks other events", () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        leavePending();
        window.lintrk = () => {
          throw new Error("insight tag broke");
        };
        const capture = vi.fn();

        const analytics = analyticsFor({ isSaaS: true, isDevelopment: false, capture });
        analytics.track({ name: "signed_in" });

        expect(capture).toHaveBeenCalledWith("signed_in", expect.any(Object));
      });
    });

    describe("when the next page belongs to a self-hosted deployment", () => {
      it("does not load the Insight Tag", () => {
        leavePending();

        analyticsFor({ isSaaS: false, isDevelopment: false });

        expect(insightScripts()).toHaveLength(0);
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
