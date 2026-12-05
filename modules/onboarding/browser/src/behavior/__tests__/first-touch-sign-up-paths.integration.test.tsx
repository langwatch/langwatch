/**
 * Spec: specs/analytics/posthog-campaign-conversion.feature, first touch through every sign-up path
 */
import { render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ATTRIBUTION_MAX_AGE_MS, readAttribution } from "../attribution.ts";
import { useAttributionCapture } from "../use-attribution-capture.ts";

const DID = "019a7c2e-1b2c-7d3e-8f40-123456789abc";

function setUrl(pathAndSearch: string) {
  window.history.replaceState({}, "", pathAndSearch);
}

function setReferrer(value: string) {
  Object.defineProperty(document, "referrer", { configurable: true, value });
}

function CaptureProvider({ children }: { children: ReactNode }) {
  useAttributionCapture();
  return <>{children}</>;
}

/** Stands in for the router sending a signed-out reader to sign in on its first render. */
function RedirectsToSignIn() {
  if (window.location.pathname !== "/auth/signin") {
    window.history.replaceState({}, "", "/auth/signin?callbackUrl=%2F");
  }
  return null;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  setUrl("/");
  setReferrer("");
});

describe("given a visitor who landed with a campaign, the site's referrer and its visitor id", () => {
  beforeEach(() => {
    setUrl(
      `/?utm_source=linkedin&lw_referrer=${encodeURIComponent("https://langwatch.ai/pricing")}&lw_did=${DID}`,
    );
    renderHook(() => useAttributionCapture());
  });

  describe("when they open the confirmation link in a new tab of the same browser", () => {
    /** @scenario "A sign-up finished in the confirmation mail's tab keeps the first touch" */
    it("reads the landing's attribution in that tab", () => {
      window.sessionStorage.clear();
      setUrl("/auth/signup?verify=token");
      setReferrer("https://mail.google.com/");
      renderHook(() => useAttributionCapture());

      expect(readAttribution()).toMatchObject({
        utmSource: "linkedin",
        referrer: "https://langwatch.ai/pricing",
        websiteDistinctId: DID,
      });
    });
  });
});

describe("given the app replaces the address with the sign-in page on its first render", () => {
  /** @scenario "A redirect to the sign-in page before any effect runs keeps the landing params" */
  it("stores the landing's campaign and website id", () => {
    setUrl(`/?utm_source=newsletter&lw_did=${DID}`);

    render(
      <CaptureProvider>
        <RedirectsToSignIn />
      </CaptureProvider>,
    );

    expect(window.location.pathname).toBe("/auth/signin");
    expect(readAttribution()).toMatchObject({ utmSource: "newsletter", websiteDistinctId: DID });
  });
});

describe("given the page's referrer is the app's own sign-in page", () => {
  beforeEach(() => setReferrer(`${window.location.origin}/auth/signin?callbackUrl=%2F`));

  /** @scenario "A referrer from the app's own pages is never the first touch" */
  it("stores no referrer, and a later landing from another site still records its own", () => {
    renderHook(() => useAttributionCapture());

    expect(readAttribution().referrer).toBeNull();

    setReferrer("https://www.google.com/");
    renderHook(() => useAttributionCapture());

    expect(readAttribution().referrer).toBe("https://www.google.com/");
  });
});

describe("given lw_referrer names the app's own sign-in page", () => {
  /** @scenario "A forwarded referrer naming the app itself is dropped" */
  it("stores no referrer", () => {
    setUrl(`/?lw_referrer=${encodeURIComponent(`${window.location.origin}/auth/signin`)}`);

    renderHook(() => useAttributionCapture());

    expect(readAttribution().referrer).toBeNull();
  });
});

describe("given a first touch stored 31 days ago", () => {
  /** @scenario "A first touch older than 30 days gives way to the next visit" */
  it("replaces it with the next visit's campaign", () => {
    window.localStorage.setItem("lw_attrib.utmSource", "old");
    window.localStorage.setItem(
      "lw_attrib.capturedAt",
      String(Date.now() - ATTRIBUTION_MAX_AGE_MS - 24 * 60 * 60 * 1000),
    );
    setUrl("/?utm_source=new");

    renderHook(() => useAttributionCapture());

    expect(readAttribution().utmSource).toBe("new");
  });

  it("keeps a first touch younger than 30 days", () => {
    window.localStorage.setItem("lw_attrib.utmSource", "recent");
    window.localStorage.setItem("lw_attrib.capturedAt", String(Date.now() - 1000));
    setUrl("/?utm_source=new");

    renderHook(() => useAttributionCapture());

    expect(readAttribution().utmSource).toBe("recent");
  });
});

describe("given the browser refuses device storage", () => {
  const original = Object.getOwnPropertyDescriptor(window, "localStorage");

  beforeEach(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("refused", "SecurityError");
      },
    });
  });

  afterEach(() => {
    if (original) Object.defineProperty(window, "localStorage", original);
  });

  /** @scenario "A browser that refuses storage still renders the app and signs up without attribution" */
  it("captures and reads without throwing, with every field empty", () => {
    setUrl(`/?utm_source=newsletter&lw_did=${DID}`);

    expect(() => renderHook(() => useAttributionCapture())).not.toThrow();
    expect(Object.values(readAttribution()).every((value) => value === null)).toBe(true);
  });
});
