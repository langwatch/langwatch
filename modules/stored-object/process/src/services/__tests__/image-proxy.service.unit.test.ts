/**
 * The proxy's media type is bare, its disposition filename is sanitised, and a share's signed
 * address holds for an hour. Covers @unit scenarios from
 * specs/security/image-proxy-response-hardening.feature and modules/share/specs/share.feature.
 */
import { HandledError } from "@langwatch/handled-error";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createStoredObjectTestSigner } from "../../app/__tests__/stored-object.fixture.ts";
import {
  type ExternalImageResponse,
  ExternalImageTooLargeError,
} from "../../channels/external-image.channel.ts";
import { MemoryExternalImageChannel } from "../../channels/memory/memory.external-image.channel.ts";
import { MemoryStoredObjectRateLimitRepository } from "../../repositories/memory/memory.stored-object-rate-limit.repository.ts";
import { ImageProxyService } from "../image-proxy.service.ts";

const BYTES = new Uint8Array([137, 80, 78, 71]);

const upstream = (contentType: string): ExternalImageResponse => ({
  ok: true,
  status: 200,
  statusText: "OK",
  contentType,
  bytes: async () => BYTES,
});

const proxied = (url: string, contentType: string) =>
  ImageProxyService.create({
    signer: createStoredObjectTestSigner(),
    rateLimits: MemoryStoredObjectRateLimitRepository.create(),
    images: MemoryExternalImageChannel.create({ [url]: upstream(contentType) }),
  }).proxy({ url });

describe("ImageProxyService.proxy", () => {
  describe("given an upstream host that answers with a PNG and a charset parameter", () => {
    describe("when a browser loads that image through the proxy", () => {
      /** @scenario "A proxied image keeps its own media type and stays cacheable" */
      it("names the media type without the parameters and stays cacheable", async () => {
        const response = await proxied("https://host.test/logo.png", "image/PNG; charset=binary");

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("cache-control")).toBe("private, max-age=31536000");
        expect(response.headers.get("content-disposition")).toBe('inline; filename="logo.png"');
      });
    });
  });

  describe("given an upstream host that answers with a scriptable picture type", () => {
    describe("when a browser loads that image through the proxy", () => {
      it("relays the bytes as an opaque download", async () => {
        const response = await proxied("https://host.test/logo.svg", "image/svg+xml");

        expect(response.headers.get("content-type")).toBe("application/octet-stream");
      });
    });
  });

  describe("given a requested URL whose last path segment carries quotes and separators", () => {
    describe("when a browser loads that image through the proxy", () => {
      /** @scenario "A proxied filename cannot inject a response header" */
      it("holds only filename-safe characters in the disposition filename", async () => {
        const url = 'https://host.test/a"; x=y\r\nSet-Cookie: s=1';
        const response = await proxied(url, "image/png");

        const disposition = response.headers.get("content-disposition") ?? "";
        expect(disposition).toMatch(/^inline; filename="[A-Za-z0-9._-]+"$/);
        expect(disposition).not.toContain("Set-Cookie:");
      });

      /** @scenario "A proxied filename cannot inject a response header" */
      it("falls back to a fixed name when the URL names no file", async () => {
        const response = await proxied("https://host.test/", "image/png");

        expect(response.headers.get("content-disposition")).toBe('inline; filename="image"');
      });
    });
  });

  describe("given an upstream host that answers with a picture over the size limit", () => {
    describe("when a browser loads that image through the proxy", () => {
      /** @scenario "A picture over the size limit is refused rather than relayed" */
      it("answers 413 with the read headers", async () => {
        const response = await ImageProxyService.create({
          signer: createStoredObjectTestSigner(),
          rateLimits: MemoryStoredObjectRateLimitRepository.create(),
          images: {
            fetch: async () => {
              throw new ExternalImageTooLargeError();
            },
          },
        }).proxy({ url: "https://host.test/huge.png" });

        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: "Image is too large" });
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      });
    });
  });

  describe("given a picture fetched from an outside host", () => {
    const url = "https://pics.host.test/private/cat.png?token=abc";

    describe("when the proxy relays it", () => {
      /** @scenario "the image proxy records the host it fetched from, never the full address" */
      it("logs the host alone", async () => {
        const { logger, lines } = createTestLogger();

        await ImageProxyService.create({
          signer: createStoredObjectTestSigner(),
          rateLimits: MemoryStoredObjectRateLimitRepository.create(),
          images: MemoryExternalImageChannel.create({ [url]: upstream("image/png") }),
          logger,
        }).proxy({ url });

        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ host: "pics.host.test", status: 200 });
        expect(JSON.stringify(lines)).not.toMatch(/private|cat\.png|token/);
      });
    });

    describe("when the proxy refuses it", () => {
      /** @scenario "the image proxy records the host it fetched from, never the full address" */
      it("logs the refusal with the host alone", async () => {
        const { logger, lines } = createTestLogger();

        await ImageProxyService.create({
          signer: createStoredObjectTestSigner(),
          rateLimits: MemoryStoredObjectRateLimitRepository.create(),
          images: MemoryExternalImageChannel.create(),
          logger,
        }).proxy({ url });

        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ host: "pics.host.test", status: 500 });
        expect(JSON.stringify(lines)).not.toMatch(/private|cat\.png|token/);
      });
    });
  });
});

/** The share link and project a seal is made for. */
const LINK = { shareId: "share_1", projectId: "project_1" };

describe("ImageProxyService.sealsFor", () => {
  describe("given an outside address a share page was handed a signed address for", () => {
    const url = "https://pics.host.test/cat.png";

    /** @scenario "A shared trace hands its viewer a short-lived signed address for each outside picture" */
    it("serves the picture within the hour and refuses it after", async () => {
      let now = Temporal.Instant.from("2026-01-01T00:00:00Z");
      const service = ImageProxyService.create({
        signer: createStoredObjectTestSigner(),
        rateLimits: MemoryStoredObjectRateLimitRepository.create(),
        images: MemoryExternalImageChannel.create({ [url]: upstream("image/png") }),
        now: () => now,
        logger: createTestLogger().logger,
      });
      const sig = service.sealsFor({ ...LINK, notAfter: null, urls: [url] })[url] ?? "";

      now = now.add({ minutes: 59 });
      expect((await service.proxySigned({ sig })).status).toBe(200);

      now = now.add({ minutes: 2 });
      await expect(service.proxySigned({ sig })).rejects.toMatchObject({
        status: 401,
      });
    });
  });
});

describe("ImageProxyService.sealsFor, for a link that expires within the hour", () => {
  const url = "https://pics.host.test/cat.png";

  /** @scenario "a share's picture seal lapses no later than the share" */
  it("opens until the link expires and refuses the picture from then on", async () => {
    let now = Temporal.Instant.from("2026-01-01T00:00:00Z");
    const service = ImageProxyService.create({
      signer: createStoredObjectTestSigner(),
      rateLimits: MemoryStoredObjectRateLimitRepository.create(),
      images: MemoryExternalImageChannel.create({ [url]: upstream("image/png") }),
      now: () => now,
      logger: createTestLogger().logger,
    });
    const notAfter = new Date("2026-01-01T00:10:00Z");
    const sig = service.sealsFor({ ...LINK, notAfter, urls: [url] })[url] ?? "";

    now = now.add({ minutes: 9, seconds: 59 });
    await expect(service.openSeal({ sig, callerAddress: null })).resolves.toEqual(LINK);
    expect((await service.proxySigned({ sig })).status).toBe(200);

    now = now.add({ seconds: 1 });
    await expect(service.openSeal({ sig, callerAddress: null })).rejects.toMatchObject({
      status: 401,
    });
    await expect(service.proxySigned({ sig })).rejects.toMatchObject({
      status: 401,
    });
  });

  it("seals nothing for a link that has already expired", () => {
    const now = Temporal.Instant.from("2026-01-01T00:00:00Z");
    const service = ImageProxyService.create({
      signer: createStoredObjectTestSigner(),
      rateLimits: MemoryStoredObjectRateLimitRepository.create(),
      images: MemoryExternalImageChannel.create(),
      now: () => now,
      logger: createTestLogger().logger,
    });

    const sealed = service.sealsFor({
      ...LINK,
      notAfter: new Date("2026-01-01T00:00:00Z"),
      urls: [url],
    });

    expect(sealed).toEqual({});
  });
});

describe("ImageProxyService, for a share page's signed addresses", () => {
  const url = "https://pics.host.test/cat.png";

  function signedService() {
    const images = MemoryExternalImageChannel.create({ [url]: upstream("image/png") });
    const service = ImageProxyService.create({
      signer: createStoredObjectTestSigner(),
      rateLimits: MemoryStoredObjectRateLimitRepository.create(),
      images,
      logger: createTestLogger().logger,
    });
    const sig = service.sealsFor({ ...LINK, notAfter: null, urls: [url] })[url] ?? "";

    return { service, images, sig };
  }

  /** Opens the seal as share's picture route does, then relays it if the ask was allowed. */
  const ask = async (
    service: ImageProxyService,
    sig: string,
    callerAddress: string | null,
  ): Promise<number> => {
    try {
      await service.openSeal({ sig, callerAddress });
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "image_proxy_rate_limited") {
        expect(error.meta.retryAfterMs).toBeGreaterThan(0);
        return error.httpStatus;
      }
      throw error;
    }
    return (await service.proxySigned({ sig })).status;
  };

  describe("when one network address asks past its minute's allowance", () => {
    /** @scenario "the image proxy limits how often signed addresses are relayed" */
    it("refuses the seal with 429 and a wait, and fetches nothing for it", async () => {
      const { service, images, sig } = signedService();
      for (let n = 0; n < 300; n += 1) {
        expect(await ask(service, sig, "203.0.113.1")).toBe(200);
      }

      const refused = await ask(service, sig, "203.0.113.1");
      const elsewhere = await ask(service, sig, "203.0.113.2");

      expect(refused).toBe(429);
      expect(elsewhere).toBe(200);
      expect(images.requested).toHaveLength(301);
    });
  });

  describe("when a share's addresses are asked past the share's minute's allowance", () => {
    /** @scenario "the image proxy limits how often signed addresses are relayed" */
    it("refuses every address with 429, and callers with no known address", async () => {
      const { service, images, sig } = signedService();
      for (let n = 0; n < 3000; n += 1) {
        const callerAddress = `10.0.${Math.floor(n / 250)}.${n % 250}`;
        expect(await ask(service, sig, callerAddress)).toBe(200);
      }

      const fresh = await ask(service, sig, "198.51.100.7");
      const unknown = await ask(service, sig, null);

      expect(fresh).toBe(429);
      expect(unknown).toBe(429);
      expect(images.requested).toHaveLength(3000);
    });
  });

  describe("when a peer asks for signed addresses", () => {
    /** @scenario "the image proxy signs only outside web addresses it can seal" */
    it("refuses more than a hundred addresses at once", () => {
      const { service } = signedService();
      const many = Array.from({ length: 101 }, (_, index) => `https://pics.host.test/${index}.png`);

      expect(() => service.sealsFor({ ...LINK, notAfter: null, urls: many })).toThrow(z.ZodError);
    });

    /** @scenario "the image proxy signs only outside web addresses it can seal" */
    it("signs the web addresses it can seal and leaves the rest unsigned", () => {
      const { service } = signedService();
      const tooWideToSeal = `https://pics.host.test/${"\u732b".repeat(1500)}.png`;

      const signed = service.sealsFor({
        ...LINK,
        notAfter: null,
        urls: [
          url,
          "javascript:alert(1)",
          "ftp://pics.host.test/cat.png",
          "/api/files/x",
          tooWideToSeal,
        ],
      });

      expect(Object.keys(signed)).toEqual([url]);
    });
  });
});
