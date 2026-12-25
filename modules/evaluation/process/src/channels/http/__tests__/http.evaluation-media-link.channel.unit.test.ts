/**
 * What a judge gets from a public address, and what it never opens.
 * @see modules/evaluation/specs/judge-media.feature
 */
import http from "node:http";

import { createSsrfUrlValidator, type SsrfUrlValidator } from "@langwatch/egress";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { HttpEvaluationMediaLinkChannel } from "../http.evaluation-media-link.channel.ts";

const MAX_BYTES = 1024;
const PICTURE = Buffer.alloc(512, 1);
const PNG = { "content-type": "image/png" };

let server: http.Server;
let requests = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests += 1;
    switch (req.url) {
      case "/small.png":
        return res.writeHead(200, PNG).end(PICTURE);
      case "/moved.png":
        return res.writeHead(302, { location: "/small.png" }).end();
      case "/page":
        return res.writeHead(200, { "content-type": "text/html" }).end("<html></html>");
      case "/declared.png":
        return res.writeHead(200, { ...PNG, "content-length": MAX_BYTES + 1 }).write(PICTURE);
      case "/slow.png":
        return res.writeHead(200, PNG).write(PICTURE);
      case "/undeclared.png":
        res.writeHead(200, PNG).write(PICTURE);
        res.write(PICTURE);
        return res.end(PICTURE);
      default:
        return res.writeHead(404, PNG).end(PICTURE);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const read = ({
  path,
  blockLocal = false,
  signal,
  ...options
}: {
  path: string;
  blockLocal?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  validate?: SsrfUrlValidator;
}) => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server is not listening");
  requests = 0;
  return HttpEvaluationMediaLinkChannel.create({
    policy: { blockLocal, allowedHosts: [], verifyTls: true },
    ...options,
  }).read({ url: `http://127.0.0.1:${address.port}${path}`, maxBytes: MAX_BYTES, signal });
};

describe("HttpEvaluationMediaLinkChannel.read", () => {
  describe("given an image within the limit", () => {
    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it.each(["/small.png", "/moved.png"])("reads %s", async (path) => {
      const answer = await read({ path });

      expect(answer).toEqual({ kind: "read", mediaType: "image/png", bytes: PICTURE });
    });
  });

  describe("given a private address on a deployment that blocks them", () => {
    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it("sends no request", async () => {
      expect(await read({ path: "/small.png", blockLocal: true })).toEqual({
        kind: "not_available",
      });
      expect(requests).toBe(0);
    });
  });

  describe("given an address with no image to read", () => {
    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it("answers that an error answer is not available", async () => {
      expect(await read({ path: "/gone.png" })).toEqual({ kind: "not_available" });
    });

    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it("names the type of a page", async () => {
      expect(await read({ path: "/page" })).toMatchObject({ kind: "read", mediaType: "text/html" });
    });
  });

  describe("given an address that takes too long", () => {
    const neverChecked: SsrfUrlValidator = () => new Promise(() => undefined);
    /** The first address is checked as usual; the one it redirects to never is. */
    const redirectNeverChecked = (): SsrfUrlValidator => {
      const check = createSsrfUrlValidator({ blockLocal: false, allowedHosts: [] });
      let checks = 0;
      return (url, options) => (checks++ === 0 ? check(url, options) : neverChecked(url));
    };

    /** @scenario "The files of a call are read within one time limit" */
    it("answers that a picture that stops halfway is not available", async () => {
      const answer = await read({ path: "/slow.png", timeoutMs: 200 });

      expect(answer).toEqual({ kind: "not_available" });
    });

    /** @scenario "The files of a call are read within one time limit" */
    it.each([
      ["the address", "/small.png", () => neverChecked],
      ["a redirect", "/moved.png", redirectNeverChecked],
    ])("does not wait past its time for the check of %s", async (_name, path, validateOf) => {
      const answer = await read({ path, timeoutMs: 200, validate: validateOf() });

      expect(answer).toEqual({ kind: "not_available" });
    });

    /** @scenario "A caller who stops ends the reading of files" */
    it("ends with the caller's own reason while an address is being checked", async () => {
      const caller = new AbortController();
      const reading = read({ path: "/small.png", signal: caller.signal, validate: neverChecked });

      caller.abort(new Error("stopped"));

      await expect(reading).rejects.toThrow("stopped");
    });
  });

  describe("given an image over the limit", () => {
    /** @scenario "A public address is fetched behind the deployment's address fence" */
    it.each(["/declared.png", "/undeclared.png"])("stops reading %s", async (path) => {
      expect(await read({ path })).toEqual({ kind: "too_large" });
    });
  });
});
