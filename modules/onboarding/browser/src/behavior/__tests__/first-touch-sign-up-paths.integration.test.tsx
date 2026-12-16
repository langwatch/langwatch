/**
 * Spec: specs/analytics/posthog-campaign-conversion.feature, first touch through every sign-up path
 */
import { render, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { forgetFirstTouch, readAttribution } from "../attribution.ts";
import { onboardingFirstTouchAttribution } from "../first-touch-attribution.capability.ts";

const DID = "019a7c2e-1b2c-7d3e-8f40-123456789abc";
const LANDING = `/?utm_source=linkedin&lw_referrer=${encodeURIComponent("https://langwatch.ai/pricing")}&lw_did=${DID}`;
const attribution = onboardingFirstTouchAttribution;

function setUrl(pathAndSearch: string) {
  window.history.replaceState({}, "", pathAndSearch);
}

function setReferrer(value: string) {
  Object.defineProperty(document, "referrer", { configurable: true, value });
}

/** A fresh page load: memory starts empty and the shell's outermost provider captures. */
function loadPage({ url, referrer = "" }: { url: string; referrer?: string }) {
  forgetFirstTouch();
  setUrl(url);
  setReferrer(referrer);
  renderHook(() => attribution.useCapture());
}

function CaptureProvider({ children }: { children: ReactNode }) {
  attribution.useCapture();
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
  forgetFirstTouch();
  setUrl("/");
  setReferrer("");
});

describe("given a visitor who lands with a campaign, the site's referrer and its visitor id", () => {
  /** @scenario "Attribution is held in memory and never written to the device" */
  it("holds the first touch and writes nothing to session or local storage", () => {
    loadPage({ url: LANDING, referrer: "https://langwatch.ai/" });

    expect(readAttribution()).toMatchObject({
      utmSource: "linkedin",
      referrer: "https://langwatch.ai/pricing",
      websiteDistinctId: DID,
    });
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);
  });
});

describe("given the sign-in page loads with the landing URL as its callbackUrl", () => {
  /** @scenario "The sign-in redirect keeps the landing's first touch in its callbackUrl" */
  it("holds the landing's first touch", () => {
    loadPage({ url: `/auth/signin?callbackUrl=${encodeURIComponent(LANDING)}` });

    expect(readAttribution()).toMatchObject({
      utmSource: "linkedin",
      referrer: "https://langwatch.ai/pricing",
      websiteDistinctId: DID,
    });
  });

  it("ignores a callbackUrl that is not a path on this site", () => {
    loadPage({
      url: `/auth/signin?callbackUrl=${encodeURIComponent("https://evil.example/?utm_source=x")}`,
    });

    expect(readAttribution().utmSource).toBeNull();
  });
});

describe("given the app replaces the address with the sign-in page on its first render", () => {
  /** @scenario "A redirect to the sign-in page before any effect runs keeps the landing params" */
  it("holds the landing's campaign and website id", () => {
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

describe("given a held first touch when the sign-up form asks for a confirmation link", () => {
  /** @scenario "A sign-up request carries the held first touch to the server" */
  it("answers the first touch the request carries, leaving out what the contract refuses", () => {
    loadPage({
      url: `/auth/signup?utm_source=linkedin&lw_did=${DID}&lw_referrer=${encodeURIComponent("javascript:alert(1)")}`,
    });

    expect(attribution.firstTouch()).toEqual({ utmSource: "linkedin", websiteDistinctId: DID });
  });
});

describe("given a confirmation link opened in a new tab from a mail client", () => {
  /** @scenario "A sign-up confirmed in a new tab keeps the first touch from its link" */
  it("holds the link's first touch and does not take the mail client for the referrer", () => {
    loadPage({
      url: `/auth/signup?verify=tok_1&utm_source=linkedin&lw_did=${DID}&lw_ft=1`,
      referrer: "https://mail.google.com/",
    });

    expect(readAttribution()).toMatchObject({
      utmSource: "linkedin",
      websiteDistinctId: DID,
      referrer: null,
    });
  });
});

describe("given a held first touch when the sign-up navigates in full", () => {
  beforeEach(() => loadPage({ url: LANDING }));

  /** @scenario "The sign-up's full navigations carry the held first touch" */
  it("adds the first touch and the marker to a path on this site", () => {
    const carried = new URL(attribution.carry({ path: "/auth/join" }), "https://app.test");

    expect(carried.pathname).toBe("/auth/join");
    expect(carried.searchParams.get("utm_source")).toBe("linkedin");
    expect(carried.searchParams.get("lw_referrer")).toBe("https://langwatch.ai/pricing");
    expect(carried.searchParams.get("lw_did")).toBe(DID);
    expect(carried.searchParams.get("lw_ft")).toBe("1");
  });

  /** @scenario "The sign-up's full navigations carry the held first touch" */
  it("keeps params already on the path and leaves addresses off this site untouched", () => {
    const carried = new URL(
      attribution.carry({ path: "/?utm_source=newsletter&x=1" }),
      "https://app.test",
    );

    expect(carried.searchParams.get("utm_source")).toBe("newsletter");
    expect(carried.searchParams.get("x")).toBe("1");
    expect(attribution.carry({ path: "https://evil.example/" })).toBe("https://evil.example/");
    expect(attribution.carry({ path: "//evil.example/" })).toBe("//evil.example/");
  });

  /** @scenario "The sign-up's full navigations carry the held first touch" */
  it("leaves a path whose normalised form would leave the site untouched", () => {
    expect(attribution.carry({ path: "/a/..//evil.example/" })).toBe("/a/..//evil.example/");
  });

  it("is held again by the page load the carried path leads to", () => {
    const next = attribution.carry({ path: "/" });
    loadPage({ url: next, referrer: `${window.location.origin}/auth/join` });

    expect(readAttribution()).toMatchObject({
      utmSource: "linkedin",
      referrer: "https://langwatch.ai/pricing",
      websiteDistinctId: DID,
    });
  });
});

describe("given a held campaign when the destination names a campaign of its own", () => {
  /** @scenario "The sign-up's full navigations carry the held first touch" */
  it("keeps the destination's campaign whole and still carries the referrer", () => {
    loadPage({ url: `/?utm_source=linkedin&utm_campaign=launch&lw_did=${DID}` });
    const carried = new URL(
      attribution.carry({ path: "/?utm_source=newsletter" }),
      "https://app.test",
    );

    expect(carried.searchParams.get("utm_source")).toBe("newsletter");
    expect(carried.searchParams.get("utm_campaign")).toBeNull();
    expect(carried.searchParams.get("lw_did")).toBe(DID);
  });
});

describe("given a signed-out landing from a search engine that is sent to sign in", () => {
  /** @scenario "The sign-in redirect keeps the landing's first touch in its callbackUrl" */
  it("holds the search engine as the referrer on the sign-in page", () => {
    loadPage({ url: "/?utm_source=linkedin", referrer: "https://www.google.com/search?q=x" });
    const callbackUrl = attribution.carry({ path: "/?utm_source=linkedin" });
    loadPage({
      url: `/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`,
      referrer: `${window.location.origin}/`,
    });

    expect(readAttribution()).toMatchObject({
      utmSource: "linkedin",
      referrer: "https://www.google.com/search",
    });
  });
});

describe("given no held first touch when the sign-up navigates in full", () => {
  /** @scenario "Without a held first touch the sign-up's navigations are unchanged" */
  it("leaves the path as it was", () => {
    expect(attribution.carry({ path: "/auth/join" })).toBe("/auth/join");
  });
});

describe("given the page's referrer is the app's own sign-in page", () => {
  /** @scenario "A referrer from the app's own pages is never the first touch" */
  it("holds no referrer, and a later landing from another site still records its own", () => {
    loadPage({ url: "/", referrer: `${window.location.origin}/auth/signin?callbackUrl=%2F` });

    expect(readAttribution().referrer).toBeNull();

    loadPage({ url: "/", referrer: "https://www.google.com/" });

    expect(readAttribution().referrer).toBe("https://www.google.com/");
  });
});

describe("given lw_referrer names the app's own sign-in page", () => {
  /** @scenario "A forwarded referrer naming the app itself is dropped" */
  it("holds no referrer", () => {
    loadPage({
      url: `/?lw_referrer=${encodeURIComponent(`${window.location.origin}/auth/signin`)}`,
    });

    expect(readAttribution().referrer).toBeNull();
  });
});

describe("given the browser refuses session and local storage", () => {
  const originals = {
    sessionStorage: Object.getOwnPropertyDescriptor(window, "sessionStorage"),
    localStorage: Object.getOwnPropertyDescriptor(window, "localStorage"),
  };

  beforeEach(() => {
    for (const name of ["sessionStorage", "localStorage"] as const) {
      Object.defineProperty(window, name, {
        configurable: true,
        get() {
          throw new DOMException("refused", "SecurityError");
        },
      });
    }
  });

  afterEach(() => {
    for (const name of ["sessionStorage", "localStorage"] as const) {
      const original = originals[name];
      if (original) Object.defineProperty(window, name, original);
    }
  });

  /** @scenario "A browser that refuses storage still captures and signs up with the first touch" */
  it("captures without throwing and the onboarding form reads the landing's first touch", () => {
    expect(() => loadPage({ url: LANDING })).not.toThrow();
    expect(readAttribution()).toMatchObject({ utmSource: "linkedin", websiteDistinctId: DID });
  });
});
