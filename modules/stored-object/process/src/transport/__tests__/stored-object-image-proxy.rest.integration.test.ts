/**
 * @vitest-environment node
 * `GET /api/image-proxy` pinned to main's statuses and bodies, cached only privately, for signed-in
 * callers; `GET /api/image-proxy/signed` for a browser with no session holding a share's seal.
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import {
  bindMiddlewareContext,
  BrowserSessionIdentity,
  callerAddressContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  createStoredObjectTestApp,
  createStoredObjectTestSigner,
} from "../../app/__tests__/stored-object.fixture.ts";
import {
  type ExternalImageResponse,
  ExternalImageTooLargeError,
} from "../../channels/external-image.channel.ts";
import { MemoryExternalImageChannel } from "../../channels/memory/memory.external-image.channel.ts";
import { storedObjectImageProxyRest } from "../stored-object-image-proxy.rest.ts";

const PNG = new Uint8Array([137, 80, 78, 71]);
const SIGNED_IN = "session=signed-in";
const CAT = "https://pics.test/cat.png";

const answered = (over: Partial<ExternalImageResponse>): ExternalImageResponse => ({
  ok: true,
  status: 200,
  statusText: "OK",
  contentType: "image/png",
  bytes: async () => PNG,
  ...over,
});

function proxy() {
  const images = MemoryExternalImageChannel.create({
    "https://pics.test/cat.png": answered({}),
    "https://pics.test/evil.svg": answered({ contentType: "image/svg+xml" }),
    "https://pics.test/page": answered({ contentType: "text/html" }),
    "https://pics.test/gone": answered({ ok: false, status: 404, statusText: "Not Found" }),
    "https://pics.test/origin-down": answered({ ok: false, status: 520, statusText: "" }),
    "https://pics.test/huge.png": answered({
      bytes: async () => {
        throw new ExternalImageTooLargeError();
      },
    }),
  });
  const signer = createStoredObjectTestSigner();
  const app = createStoredObjectTestApp({ images, parts: { signer } });
  const door = BrowserSessionIdentity.create({
    sessions: SessionReader.create({
      verify: async (request: Request) =>
        request.headers.get("cookie") === SIGNED_IN ? { userId: "user_1" } : null,
    }),
    authz: createApiFixture<Authorize>({
      getDecision: async () => ({ permitted: false, organizationRole: null }),
      getPlatformDecision: async () => ({ permitted: false }),
    }),
    publicBaseUrl: void 0,
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    identity: door,
    doors: { browser: door },
  });
  const hono = runtime.mount(storedObjectImageProxyRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    // Stands in for the door's resolved address, which an in-process request does not carry.
    middlewareContext: [
      bindMiddlewareContext(callerAddressContext, (request) =>
        request.headers.get("x-test-address"),
      ),
    ],
  });

  const ask = (query: string, cookie: string | null = SIGNED_IN) =>
    hono.fetch(
      new Request(`http://api.test/api/image-proxy${query}`, {
        headers: cookie ? { cookie } : {},
      }),
    );

  /** A same-origin path as the share page hands it over, asked with no session. */
  const open = (path: string, address = "203.0.113.9") =>
    hono.fetch(new Request(`http://api.test${path}`, { headers: { "x-test-address": address } }));

  return Object.assign(ask, { images, app, signer, open });
}

/** The same seal with one hex digit of its sealed body changed. */
const altered = (path: string): string => {
  const url = new URL(path, "http://api.test");
  const [iv, body = "", tag] = (url.searchParams.get("sig") ?? "").split(":");
  url.searchParams.set(
    "sig",
    [iv, `${body[0] === "0" ? "1" : "0"}${body.slice(1)}`, tag].join(":"),
  );
  return `${url.pathname}${url.search}`;
};

const at = (url: string) => `?url=${encodeURIComponent(url)}`;

describe("GET /api/image-proxy", () => {
  describe("given a caller who is not signed in", () => {
    /** @scenario "the image proxy refuses a caller who is not signed in" */
    it("answers 401 and fetches nothing", async () => {
      const ask = proxy();

      const response = await ask(at("https://pics.test/cat.png"), null);

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "unauthorized" });
      expect(ask.images.requested).toEqual([]);
    });
  });

  /** @scenario "the image proxy serves a picture with a year-long cache" */
  it("serves the picture with its media type, a private year-long cache and the read headers", async () => {
    const response = await proxy()(at("https://pics.test/cat.png"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, max-age=31536000");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
  });

  /** @scenario "Proxied image bytes cannot run script on the product origin" */
  it("sandboxes a relayed SVG, forbids sniffing and leaks no referrer", async () => {
    const response = await proxy()(at("https://pics.test/evil.svg"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });

  /** @scenario "the image proxy refuses a request that names no address" */
  it("answers 400 Missing url", async () => {
    const response = await proxy()("");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Missing url" });
  });

  /** @scenario "the image proxy refuses an address that is not a picture" */
  /** @scenario "A proxied response that is not an image is refused" */
  it("answers 400 for something other than a picture", async () => {
    const response = await proxy()(at("https://pics.test/page"));

    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ error: "URL does not point to an image" });
  });

  /** @scenario "the image proxy passes on an outside refusal" */
  it("answers the upstream status with main's sentence", async () => {
    const response = await proxy()(at("https://pics.test/gone"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Failed to fetch image: Not Found" });
  });

  /** @scenario "the image proxy passes on an outside refusal" */
  it("echoes an upstream status no registry names, as main did", async () => {
    const response = await proxy()(at("https://pics.test/origin-down"));

    expect(response.status).toBe(520);
    expect(await response.json()).toEqual({ error: "Failed to fetch image: " });
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  /** @scenario "the image proxy refuses a picture over the size limit" */
  it("answers 413 for a picture over the size limit", async () => {
    const response = await proxy()(at("https://pics.test/huge.png"));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Image is too large" });
  });

  /** @scenario "the image proxy answers 500 when the address cannot be reached" */
  it("answers 500 when the fetch fails", async () => {
    const response = await proxy()(at("http://169.254.169.254/latest"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to fetch image" });
  });
});

describe("GET /api/image-proxy/signed", () => {
  describe("given a browser with no session holding the address a share page was handed", () => {
    /** @scenario "the image proxy serves a share's picture at its signed address to a browser with no session" */
    it("serves the picture the seal names, cached only privately", async () => {
      const ask = proxy();
      const signed = await ask.app.getImageProxyUrls({ shareId: "share_1", urls: [CAT] });

      const response = await ask.open(signed[CAT] ?? "");

      expect(signed[CAT]).toMatch(/^\/api\/image-proxy\/signed\?sig=/);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("private, max-age=31536000");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
      expect(ask.images.requested).toEqual([CAT]);
    });
  });

  describe("given one network address asking past its minute's allowance", () => {
    /** @scenario "the image proxy limits how often signed addresses are relayed" */
    it("answers 429 with a Retry-After and fetches nothing more for it", async () => {
      const ask = proxy();
      const signed = await ask.app.getImageProxyUrls({ shareId: "share_1", urls: [CAT] });
      for (let relay = 0; relay < 300; relay += 1) await ask.open(signed[CAT] ?? "");

      const refused = await ask.open(signed[CAT] ?? "");
      const elsewhere = await ask.open(signed[CAT] ?? "", "198.51.100.7");

      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toMatch(/^\d+$/);
      expect(elsewhere.status).toBe(200);
      expect(ask.images.requested).toHaveLength(301);
    });
  });

  describe("given a signed address that does not hold", () => {
    /** @scenario "the image proxy refuses a signed address that was altered or has lapsed" */
    it("refuses an altered seal with 401 and fetches nothing", async () => {
      const ask = proxy();
      const signed = await ask.app.getImageProxyUrls({ shareId: "share_1", urls: [CAT] });

      const response = await ask.open(altered(signed[CAT] ?? ""));

      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ code: "unauthorized" });
      expect(ask.images.requested).toEqual([]);
    });

    /** @scenario "the image proxy refuses a signed address that was altered or has lapsed" */
    it("refuses a seal whose time has passed with 401 and fetches nothing", async () => {
      const ask = proxy();
      const lapsed = ask.signer.imageProxyPathFor({
        url: CAT,
        shareId: "share_1",
        expiresAt: nowInstant().subtract({ seconds: 1 }),
      });

      const response = await ask.open(lapsed);

      expect(response.status).toBe(401);
      expect(ask.images.requested).toEqual([]);
    });

    /** @scenario "the image proxy refuses a signed address that was altered or has lapsed" */
    it("refuses a stored object's read seal passed off as a picture's", async () => {
      const ask = proxy();
      const read = ask.signer.readPathFor({
        projectId: "project_1",
        objectId: "object_1",
        expiresAt: nowInstant().add({ minutes: 5 }),
      });
      const sig = new URL(read, "http://api.test").searchParams.get("sig") ?? "";

      const response = await ask.open(`/api/image-proxy/signed?sig=${encodeURIComponent(sig)}`);

      expect(response.status).toBe(401);
      expect(ask.images.requested).toEqual([]);
    });
  });
});
