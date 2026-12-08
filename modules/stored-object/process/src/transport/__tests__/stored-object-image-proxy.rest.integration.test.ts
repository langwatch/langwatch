/**
 * @vitest-environment node
 * `GET /api/image-proxy` pinned to main's statuses and bodies, cached only privately, for signed-in
 * callers; and the seals a share page's pictures are relayed by, for share's picture route.
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import {
  BrowserSessionIdentity,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { HandledError } from "@langwatch/handled-error";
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
import { MemoryStoredObjectRateLimitRepository } from "../../repositories/memory/memory.stored-object-rate-limit.repository.ts";
import { storedObjectImageProxyRest } from "../stored-object-image-proxy.rest.ts";

const PNG = new Uint8Array([137, 80, 78, 71]);
const SIGNED_IN = "session=user_1";
const CAT = "https://pics.test/cat.png";

/** `session=user_<n>` signs in as `user_<n>`; anything else is no session. */
const sessionUserOf = (cookie: string | null): { userId: string } | null =>
  cookie?.startsWith("session=user_") ? { userId: cookie.slice("session=".length) } : null;

const answered = (over: Partial<ExternalImageResponse>): ExternalImageResponse => ({
  ok: true,
  status: 200,
  statusText: "OK",
  contentType: "image/png",
  bytes: async () => PNG,
  ...over,
});

/** Auth's refusal as the door passes it on; this package does not import auth's contract. */
class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "confirm your email address first", { httpStatus: 403 });
  }
}

/** A signed-in caller whose address the door finds unconfirmed (ADR-220). */
const unconfirmedAuthorization = (): Readonly<{ forRequest(): Authorize }> => ({
  forRequest: () => ({
    ...restTestAuthorization().forRequest(),
    assertEmailConfirmed: async () => {
      throw new EmailConfirmationRequired();
    },
  }),
});

function proxy({ authorization = restTestAuthorization() } = {}) {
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
      verify: async (request: Request) => sessionUserOf(request.headers.get("cookie")),
    }),
    authz: createApiFixture<Authorize>({
      getDecision: async () => ({ permitted: false, organizationRole: null }),
      getPlatformDecision: async () => ({ permitted: false }),
    }),
    publicBaseUrl: void 0,
  });
  const runtime = createRestRuntime({
    authorization,
    identity: door,
    doors: { browser: door },
    rateLimiter: MemoryStoredObjectRateLimitRepository.create(),
  });
  const hono = runtime.mount(storedObjectImageProxyRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
  });

  const ask = (query: string, cookie: string | null = SIGNED_IN) =>
    hono.fetch(
      new Request(`http://api.test/api/image-proxy${query}`, {
        headers: cookie ? { cookie } : {},
      }),
    );

  return Object.assign(ask, { images, app, signer });
}

/** The same seal with one hex digit of its sealed body changed. */
const altered = (sig: string): string => {
  const [iv, body = "", tag] = sig.split(":");
  return [iv, `${body[0] === "0" ? "1" : "0"}${body.slice(1)}`, tag].join(":");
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

  describe("given a signed-in person whose address is unconfirmed", () => {
    /** @scenario "Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations" */
    it("answers 403 email_confirmation_required and fetches nothing", async () => {
      const ask = proxy({ authorization: unconfirmedAuthorization() });

      const response = await ask(at("https://pics.test/cat.png"));

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "email_confirmation_required" });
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

describe("GET /api/image-proxy, counted per signed-in user", () => {
  describe("given a signed-in browser that has asked 300 times this minute", () => {
    /** @scenario "the image proxy limits how often one signed-in browser asks" */
    it("answers 429 rate_limited with Retry-After, fetches nothing, and still serves another user", async () => {
      const ask = proxy();
      for (let index = 0; index < 300; index += 1) {
        expect((await ask(at(CAT))).status).toBe(200);
      }
      const fetchedBefore = ask.images.requested.length;

      const refused = await ask(at(CAT));

      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: "rate_limited" });
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(ask.images.requested).toHaveLength(fetchedBefore);
      expect((await ask(at(CAT), "session=user_2")).status).toBe(200);
    });
  });
});

describe("a share page's picture seals, relayed for share's picture route", () => {
  const LINK = { shareId: "share_1", projectId: "project_1" };
  const relay = (app: ReturnType<typeof proxy>["app"], sig: string) =>
    app.proxySignedImage({ sig });
  const ADDRESS = "203.0.113.9";

  describe("given the seal a share page was handed", () => {
    /** @scenario "the image proxy serves a share's picture at its signed address to a browser with no session" */
    it("names its link and relays the picture, cached only privately", async () => {
      const ask = proxy();
      const sealed = await ask.app.sealImageProxyAddresses({
        ...LINK,
        notAfter: null,
        urls: [CAT],
      });

      const owner = await ask.app.openImageProxySeal({
        sig: sealed[CAT] ?? "",
        callerAddress: ADDRESS,
      });
      const response = await relay(ask.app, sealed[CAT] ?? "");

      expect(owner).toEqual(LINK);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe("private, max-age=31536000");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
      expect(ask.images.requested).toEqual([CAT]);
    });
  });

  describe("given a seal that does not hold", () => {
    /** @scenario "the image proxy refuses a signed address that was altered or has lapsed" */
    it("refuses an altered seal with 401 and fetches nothing", async () => {
      const ask = proxy();
      const sealed = await ask.app.sealImageProxyAddresses({
        ...LINK,
        notAfter: null,
        urls: [CAT],
      });
      const sig = altered(sealed[CAT] ?? "");

      await expect(
        ask.app.openImageProxySeal({ sig, callerAddress: ADDRESS }),
      ).rejects.toMatchObject({ status: 401 });
      await expect(relay(ask.app, sig)).rejects.toMatchObject({ status: 401 });
      expect(ask.images.requested).toEqual([]);
    });

    /** @scenario "the image proxy refuses a signed address that was altered or has lapsed" */
    it("refuses a seal whose time has passed with 401 and fetches nothing", async () => {
      const ask = proxy();
      const lapsed = ask.signer.imageProxySealFor({
        url: CAT,
        ...LINK,
        expiresAt: nowInstant().subtract({ seconds: 1 }),
      });

      await expect(relay(ask.app, lapsed)).rejects.toMatchObject({ status: 401 });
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

      await expect(relay(ask.app, sig)).rejects.toMatchObject({ status: 401 });
      expect(ask.images.requested).toEqual([]);
    });
  });
});
