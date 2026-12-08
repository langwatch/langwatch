/**
 * What a raw request target may reach: the connect host only its own routes, no host a dot segment.
 * Spec: specs/security/connect-host-route-scope.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { RequestTargetScope } from "../request-target-scope.ts";

type Line = { context: Record<string, unknown>; message: string };

function recordingLogger(): { lines: Line[]; warn(context: object, message: string): void } {
  const lines: Line[] = [];
  return {
    lines,
    warn: (context, message) => {
      lines.push({ context: context as Record<string, unknown>, message });
    },
  };
}

const CONNECT = "connect.example.test";

describe("RequestTargetScope", () => {
  const scope = RequestTargetScope.create({ connectHost: CONNECT, logger: recordingLogger() });

  describe("when a request arrives on the connect host", () => {
    /** @scenario "other spellings of an app route on the connect host are answered 404" */
    it.each([
      ["/api/auth/get-session", CONNECT],
      ["//api/auth/session", CONNECT],
      ["/API/connect/v1/license/sync", CONNECT],
      ["/api/connect/v1", CONNECT],
      ["/v1/traces", CONNECT],
      ["/api/auth/session", "CONNECT.example.test:443"],
      ["/api/auth/session", "connect.example.test."],
      ["http://app.example.test/api/auth/session", CONNECT],
      ["http://connect.example.test/api/auth/me", "app.example.test"],
      ["http://%63onnect.example.test/api/auth/session", "app.example.test"],
      ["http://user@CONNECT.example.test:80/api/auth/session", "app.example.test"],
      ["http:///api/connect/v1/license/sync", CONNECT],
      ["http:///connect.example.test/api/auth/session", "app.example.test"],
      ["http:////connect.example.test/api/auth/session", "app.example.test"],
      ["http://[::1/api/connect/v1/license/sync", CONNECT],
      ["/api/auth/session", "%63onnect.example.test"],
      ["/api/auth/session", "connect.example.test:bad"],
      ["*", CONNECT],
    ])("answers %s with Host %s 404", (target, host) => {
      expect(scope.refusalOf({ target, host })).toEqual({
        status: 404,
        reason: "outside_connect_routes",
      });
    });

    it.each([
      "/api/connect/v1/license/sync",
      "/api/connect/v1/license/activate",
      "/api/connect/v1/upgrade-diagnostics",
      "/api/connect/v1/stats?x=1",
      "http://connect.example.test/api/connect/v1/license/sync",
    ])("lets %s through", (target) => {
      expect(scope.refusalOf({ target, host: CONNECT })).toBeNull();
    });
  });

  describe("when a request arrives on another host", () => {
    it.each(["app.example.test", "app.example.test:5560", undefined])(
      "lets an app route through with Host %s",
      (host) => {
        expect(scope.refusalOf({ target: "/api/auth/session", host })).toBeNull();
      },
    );

    it("lets an app route through on a host merely ending in the connect host's name", () => {
      expect(
        scope.refusalOf({ target: "/api/auth/session", host: "evil-connect.example.test" }),
      ).toBeNull();
    });
  });

  describe("when no connect host is configured", () => {
    const unscoped = RequestTargetScope.create({
      connectHost: undefined,
      logger: recordingLogger(),
    });

    it("lets an app route through whatever the host", () => {
      expect(unscoped.refusalOf({ target: "/api/auth/session", host: CONNECT })).toBeNull();
    });

    it("still refuses a dot segment", () => {
      expect(
        unscoped.refusalOf({ target: "/v1/../api/auth/session", host: "app.example.test" }),
      ).toEqual({ status: 400, reason: "dot_segment" });
    });
  });

  describe("when the path carries a dot segment", () => {
    /** @scenario "every spelling of a dot segment is refused" */
    it.each([
      "/v1/../api/auth/session",
      "/v1/./api/auth/session",
      "/v1/%2e%2e/api/auth/session",
      "/v1/%2E./api/auth/session",
      "/v1/.%2e/api/auth/session",
      "/v1/..%2fapi/auth/session",
      "/v1/..%2Fapi/auth/session",
      "/v1/..%5capi/auth/session",
      "/v1/..\\api/auth/session",
      "/v1/%252e%252e/api/auth/session",
      "/v1/%25252525252e%25252525252e/api/auth/session",
      "/v1/%25%32%65%25%32%65/api/auth/session",
      "/v1/%%32%65%%32%65/api/auth/session",
      "/v1/%2e%25252%2565/api/auth/session",
      "/api/connect/v1/license/..",
      "http://app.example.test/v1/../api/auth/me",
    ])("refuses %s with 400 on every host", (target) => {
      for (const host of [CONNECT, "app.example.test"]) {
        expect(scope.refusalOf({ target, host })).toEqual({ status: 400, reason: "dot_segment" });
      }
    });

    it("decodes a deeply nested escape in linear time", () => {
      const started = performance.now();
      const refusal = scope.refusalOf({
        target: `/v1/%${"25".repeat(40_000)}2e%2e/api`,
        host: "app.example.test",
      });

      expect(refusal).toEqual({ status: 400, reason: "dot_segment" });
      expect(performance.now() - started).toBeLessThan(100);
    });

    /** `%41` ("A") with every `%` spelled `%2%35`, which decodes to `%25`: one pass per level. */
    function nested(levels: number): string {
      let spelled = "%41";
      for (let level = 0; level < levels; level++) spelled = spelled.replaceAll("%", "%2%35");
      return `/v1/${spelled}/api`;
    }

    it("decodes a harmless segment nested ten levels deep and lets it through", () => {
      expect(scope.refusalOf({ target: nested(10), host: "app.example.test" })).toBeNull();
    });

    it("refuses a path still decoding after every pass, whatever it spells", () => {
      expect(scope.refusalOf({ target: nested(16), host: "app.example.test" })).toEqual({
        status: 400,
        reason: "dot_segment",
      });
    });

    it("leaves a lone escaped percent sign alone", () => {
      for (const target of ["/api/prompts/100%25-off/a", "/a%25b", "/api/files/report%2e.pdf"]) {
        expect(scope.refusalOf({ target, host: "app.example.test" })).toBeNull();
      }
    });

    /** @scenario "dots inside a segment are not dot segments" */
    it("lets dots inside a segment and dots in the query through", () => {
      expect(
        scope.refusalOf({ target: "/api/prompts/v1..2/a.b?next=/../x", host: "app.example.test" }),
      ).toBeNull();
    });
  });

  describe("when it answers a refused request", () => {
    function responseRecorder() {
      const written: { status?: number; headers?: Record<string, string>; body?: string } = {};
      return {
        written,
        response: {
          writeHead(status: number, headers: Record<string, string>) {
            written.status = status;
            written.headers = headers;
            return this;
          },
          end(body?: string) {
            written.body = body ?? "";
          },
        },
      };
    }

    let logger: ReturnType<typeof recordingLogger>;
    let answering: RequestTargetScope;
    let recorder: ReturnType<typeof responseRecorder>;

    beforeEach(() => {
      logger = recordingLogger();
      answering = RequestTargetScope.create({ connectHost: CONNECT, logger });
      recorder = responseRecorder();
    });

    it("writes the bare status with an empty body and logs the refusal", () => {
      const refused = answering.refuses({
        request: {
          method: "POST",
          url: "/api/auth/get-session?token=secret",
          headers: { host: CONNECT, "user-agent": "probe" },
        },
        response: recorder.response,
      });

      expect(refused).toBe(true);
      expect(recorder.written).toEqual({
        status: 404,
        headers: { "Content-Length": "0" },
        body: "",
      });
      expect(logger.lines).toEqual([
        {
          context: expect.objectContaining({
            code: "outside_connect_routes",
            status: 404,
            method: "POST",
            host: CONNECT,
            path: "/api/…",
          }),
          message: "request target refused: outside_connect_routes",
        },
      ]);
    });

    it("logs an absolute-form target's path without its authority", () => {
      answering.refuses({
        request: {
          method: "GET",
          url: "http://user:pass@connect.example.test/api/auth/session?x=1",
          headers: { host: `user:pass@${CONNECT}` },
        },
        response: recorder.response,
      });

      expect(logger.lines[0]?.context.path).toBe("/api/…");
      expect(logger.lines[0]?.context.host).toBe(CONNECT);
      expect(JSON.stringify(logger.lines)).not.toContain("pass");
    });

    it("logs only a refused path's first segment, so a token later in the path never reaches the log", () => {
      const opaque = "FAKE_SHARE_LINK_ID";
      for (const url of [`/share/${opaque}`, `/v1/../share/${opaque}`]) {
        answering.refuses({
          request: { method: "GET", url, headers: { host: CONNECT } },
          response: recorder.response,
        });
      }

      expect(logger.lines.map((line) => line.context.path)).toEqual(["/share/…", "/v1/…"]);
      expect(JSON.stringify(logger.lines)).not.toContain(opaque);
    });

    it("masks a first segment that is not a route word", () => {
      answering.refuses({
        request: { method: "GET", url: "/FAKE_SHARE_LINK_ID", headers: { host: CONNECT } },
        response: recorder.response,
      });

      expect(logger.lines[0]?.context.path).toBe("/:segment");
    });

    it("logs no host when the Host header does not parse, and refuses it", () => {
      const refused = answering.refuses({
        request: {
          method: "GET",
          url: "/api/auth/session",
          headers: { host: "user:pass@connect example.test" },
        },
        response: recorder.response,
      });

      expect(refused).toBe(true);
      expect(recorder.written.status).toBe(404);
      expect(logger.lines[0]?.context.host).toBeNull();
      expect(JSON.stringify(logger.lines)).not.toContain("pass");
    });

    it("leaves an allowed request alone", () => {
      expect(
        answering.refuses({
          request: { method: "GET", url: "/api/auth/session", headers: { host: "app.test" } },
          response: recorder.response,
        }),
      ).toBe(false);
      expect(recorder.written).toEqual({});
      expect(logger.lines).toEqual([]);
    });
  });
});
