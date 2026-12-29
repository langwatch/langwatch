// @vitest-environment node
import { describe, expect, it } from "vitest";

import { isFromAppPages } from "../rum-origin.rules.ts";

const APP = "https://langwatch.acme.example";

type OriginHeaders = Partial<Record<"origin" | "referer" | "fetchSite", string>>;

const readAt = (appBaseUrl: string | undefined, headers: OriginHeaders) =>
  isFromAppPages({
    origin: headers.origin,
    referer: headers.referer,
    fetchSite: headers.fetchSite,
    appBaseUrl,
  });

const read = (headers: OriginHeaders, appBaseUrl: string = APP) => readAt(appBaseUrl, headers);

describe("whether a report came from the app's own pages", () => {
  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("accepts an Origin naming the session URL's origin", () => {
    expect(read({ origin: APP })).toBe(true);
    expect(read({ origin: APP }, `${APP}/some/path/`)).toBe(true);
  });

  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("refuses an Origin naming another site, whatever else the request says", () => {
    expect(read({ origin: "https://elsewhere.example" })).toBe(false);
    expect(read({ origin: "http://langwatch.acme.example" })).toBe(false);
    expect(
      read({ origin: "https://elsewhere.example", referer: `${APP}/`, fetchSite: "same-origin" }),
    ).toBe(false);
  });

  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("reads the Referer when there is no Origin", () => {
    expect(read({ referer: `${APP}/projects/acme` })).toBe(true);
    expect(read({ referer: "https://elsewhere.example/page" })).toBe(false);
  });

  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("accepts Origin null with no Referer only when the browser says same-origin", () => {
    expect(read({ origin: "null", fetchSite: "same-origin" })).toBe(true);
    expect(read({ fetchSite: "same-origin" })).toBe(true);
    expect(read({ origin: "null", fetchSite: "cross-site" })).toBe(false);
    expect(read({ origin: "null", fetchSite: "same-site" })).toBe(false);
    expect(read({ origin: "null", fetchSite: "none" })).toBe(false);
    expect(read({ origin: "null" })).toBe(false);
    expect(read({})).toBe(false);
  });

  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("accepts a request with no signal at all on a plain-HTTP deployment only", () => {
    const plain = "http://langwatch.acme.internal:5560";

    expect(read({ origin: "null" }, plain)).toBe(true);
    expect(read({}, plain)).toBe(true);
    expect(read({ origin: "null", fetchSite: "cross-site" }, plain)).toBe(false);
    expect(read({ origin: "http://elsewhere.example" }, plain)).toBe(false);
  });

  /** @scenario "The door decides the origin from the headers a browser sets" */
  it("refuses everything when the deployment names no session URL", () => {
    expect(readAt(undefined, { origin: APP })).toBe(false);
    expect(readAt(undefined, { fetchSite: "same-origin" })).toBe(false);
    expect(read({ origin: APP }, "not a url")).toBe(false);
  });
});
