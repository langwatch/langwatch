/**
 * @vitest-environment node
 * The Presidio exchange over HTTP: which refusal each failed request is marked as.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { holdsForeignText } from "@langwatch/observability";
import { afterEach, describe, expect, it } from "vitest";

import { errorDetailOf, failureOutcomeOf } from "../../../rules/pii-redaction-model.rules.ts";
import { HttpPiiRedactionModelChannel } from "../http.pii-redaction-model.channel.ts";

let server: Server | undefined;

/** A service at a real local address; closed after each test. */
async function serving(listener: RequestListener): Promise<string> {
  const started = createServer(listener);
  server = started;
  await new Promise<void>((listening) => started.listen(0, "127.0.0.1", listening));
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}`;
}

async function stop(): Promise<void> {
  const running = server;
  server = undefined;
  running?.closeAllConnections();
  await new Promise<void>((closed) => (running ? running.close(() => closed()) : closed()));
}

/** What one detection at `endpoint` rejects with. */
const failureAt = (endpoint: string, signal = new AbortController().signal): Promise<unknown> =>
  HttpPiiRedactionModelChannel.create({ endpoint })
    .detect({ texts: ["call Ana"], entities: ["PERSON"], signal })
    .then(
      () => expect.fail("the request was answered"),
      (error: unknown) => error,
    );

describe("given a model reached over HTTP", () => {
  afterEach(stop);

  describe("when the request is refused", () => {
    /** @scenario "A fallback says which refusal it was and how large its batch was" */
    it.each([
      [422, "{}", "http_4xx"],
      [503, "{}", "http_5xx"],
      [200, "<html>not json</html>", "malformed"],
    ])("marks status %i with body %s as %s", async (status, body, detail) => {
      const endpoint = await serving((_request, response) => response.writeHead(status).end(body));

      const error = await failureAt(endpoint);

      expect(errorDetailOf(error)).toBe(detail);
      expect(failureOutcomeOf(error)).toBe("error");
    });
  });

  describe("when the refusal quotes the text it was sent", () => {
    /** @scenario "An error that quotes another service's answer is logged without it" */
    it("marks the error, so a log drops its sentence", async () => {
      const endpoint = await serving((_request, response) =>
        response.writeHead(422).end("bad input: call Ana"),
      );

      const error = await failureAt(endpoint);

      expect(String(error)).toContain("call Ana");
      expect(holdsForeignText(error)).toBe(true);
    });
  });

  describe("when the address cannot be reached", () => {
    /** @scenario "A fallback says which refusal it was and how large its batch was" */
    it("marks the failure as network", async () => {
      const endpoint = await serving(() => undefined);
      await stop();

      const error = await failureAt(endpoint);

      expect(errorDetailOf(error)).toBe("network");
      expect(failureOutcomeOf(error)).toBe("error");
    });
  });

  describe("when the caller aborts while the body is being read", () => {
    /** @scenario "A fallback says which refusal it was and how large its batch was" */
    it("stays a timeout, not a malformed answer", async () => {
      const abort = new AbortController();
      const endpoint = await serving((_request, response) => {
        response.writeHead(200).write("[");
        setTimeout(() => abort.abort(), 20);
      });

      const error = await failureAt(endpoint, abort.signal);

      expect(failureOutcomeOf(error)).toBe("timeout");
      expect(errorDetailOf(error)).not.toBe("malformed");
    });
  });
});
