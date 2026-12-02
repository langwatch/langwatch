/**
 * The service account read over real HTTPS: a local server with a certificate made for the run,
 * the token and CA written where Kubernetes mounts them.
 * @see modules/staff-access/specs/staff-access-functions-infra.feature
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { HttpStaffAccessInfraChannel } from "../http.staff-access-infra.channel.ts";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** A self-signed certificate for 127.0.0.1, written to `dir`. */
async function certificateIn(dir: string): Promise<{ key: string; cert: string }> {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const [key, cert] = await Promise.all([
    readFile(join(dir, "key.pem"), "utf8"),
    readFile(join(dir, "cert.pem"), "utf8"),
  ]);
  return { key, cert };
}

const LIMITS = { timeoutMs: 300, maxBodyBytes: 4_096 };

let server: Server;
let port: number;
let handler: Handler;
let trusted: { key: string; cert: string };
let stranger: { key: string; cert: string };
const seen: { authorization: string | undefined; path: string | undefined }[] = [];

beforeAll(async () => {
  trusted = await certificateIn(await mkdtemp(join(tmpdir(), "k8s-ca-")));
  stranger = await certificateIn(await mkdtemp(join(tmpdir(), "k8s-other-")));
  server = createServer(trusted, (req, res) => {
    seen.push({ authorization: req.headers.authorization, path: req.url });
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  seen.length = 0;
});

/** A channel reading this server with `token` and `ca` mounted as the service account. */
async function channelWith({ token = "  tok-123\n", ca = trusted.cert } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "sa-"));
  await writeFile(join(dir, "token"), token);
  await writeFile(join(dir, "ca.crt"), ca);
  return HttpStaffAccessInfraChannel.create({
    config: {
      opsInfraNamespaces: "langwatch",
      opsInfraLambdaArns: undefined,
      kubernetesServiceHost: "127.0.0.1",
      kubernetesServicePort: String(port),
    },
    serviceAccountDir: dir,
    limits: LIMITS,
  });
}

/** Sends a chunk every 100 ms and never ends the answer. */
const drip: Handler = (_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.write('{"items":[');
  const timer = setInterval(() => res.write(" "), 100);
  res.on("close", () => clearInterval(timer));
};

const answer =
  (status: number, body: string): Handler =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body);
  };

describe("HttpStaffAccessInfraChannel over HTTPS", () => {
  describe("when the cluster answers lists", () => {
    /** @scenario "The cluster is read with the mounted token over HTTPS" */
    it("sends the trimmed token as a Bearer header and lists only the named namespace", async () => {
      handler = answer(200, JSON.stringify({ items: [] }));
      const channel = await channelWith();

      const read = await channel.readCluster();

      expect(read.state).toBe("ok");
      expect(seen.length).toBe(4);
      expect(seen.every((request) => request.authorization === "Bearer tok-123")).toBe(true);
      expect(seen.every((request) => request.path?.includes("/namespaces/langwatch/"))).toBe(true);
    });
  });

  describe("when the server's certificate is not the mounted CA's", () => {
    it("refuses the connection and answers unavailable", async () => {
      handler = answer(200, JSON.stringify({ items: [] }));
      const channel = await channelWith({ ca: stranger.cert });

      await expect(channel.readCluster()).resolves.toEqual({ state: "unavailable" });
    });
  });

  describe("when the cluster answers 401 or 403", () => {
    it.each([401, 403])("answers forbidden on %i", async (status) => {
      handler = answer(status, JSON.stringify({ kind: "Status" }));
      const channel = await channelWith();

      await expect(channel.readCluster()).resolves.toEqual({ state: "forbidden" });
    });
  });

  describe("when the cluster answers too slow, too big, broken or with a 5xx", () => {
    /** @scenario "A cluster answer that is slow, too big or not JSON reads as unavailable" */
    it.each<[string, Handler]>([
      ["a 503", answer(503, "unavailable")],
      ["no answer within the timeout", () => undefined],
      ["an answer over the size cap", answer(200, JSON.stringify({ items: ["x".repeat(10_000)] }))],
      ["malformed JSON", answer(200, "{not json")],
    ])("answers unavailable on %s", async (_case, respond) => {
      handler = respond;
      const channel = await channelWith();

      await expect(channel.readCluster()).resolves.toEqual({ state: "unavailable" });
    });
  });

  describe("when the answer keeps dripping past the deadline", () => {
    /** @scenario "A cluster answer that keeps dripping past the deadline reads as unavailable" */
    it("answers unavailable once the deadline passes, though the socket never idles", async () => {
      handler = drip;
      const channel = await channelWith();
      const started = performance.now();

      const read = await channel.readCluster();

      expect(read).toEqual({ state: "unavailable" });
      expect(performance.now() - started).toBeLessThan(LIMITS.timeoutMs + 250);
    });
  });
});
