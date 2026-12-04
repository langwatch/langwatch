import { describe, expect, it } from "vitest";

import { OriginCheck } from "../origin-check.ts";

const SECRET = "s3cr3t-value-of-some-length-0123456789";
const HEADER = "x-origin-check";

const request = (peer: string, headers: Record<string, string> = {}) => ({
  socketAddress: peer,
  header: (name: string) => headers[name.toLowerCase()],
});

const check = (mode: "off" | "log" | "enforce") =>
  OriginCheck.create({ mode, header: HEADER, secret: SECRET, exemptAddresses: ["10.0.0.0/16"] });

describe("OriginCheck", () => {
  describe("when the mode is off", () => {
    /** @scenario "No mode set means no check" */
    it("serves a request without the header and judges nothing", () => {
      expect(check("off").judge(request("203.0.113.9"))).toEqual({ verdict: "off", refuse: false });
    });
  });

  describe("when the mode is enforce", () => {
    /** @scenario "A request carrying the value is valid" */
    it("serves a request carrying the secret", () => {
      expect(check("enforce").judge(request("203.0.113.9", { [HEADER]: SECRET }))).toEqual({
        verdict: "valid",
        refuse: false,
      });
    });

    /** @scenario "A request carrying another value is refused" */
    it.each([SECRET.slice(0, -1) + "x", "short", "", `${SECRET}extra`])(
      "refuses the value %j",
      (value) => {
        expect(check("enforce").judge(request("203.0.113.9", { [HEADER]: value }))).toEqual({
          verdict: "wrong",
          refuse: true,
        });
      },
    );

    /** @scenario "A request without the header is refused" */
    it("refuses a request with no header", () => {
      expect(check("enforce").judge(request("203.0.113.9"))).toEqual({
        verdict: "missing",
        refuse: true,
      });
    });

    /** @scenario "A peer inside an exempt range is served without the header" */
    it.each(["10.0.3.7", "::ffff:10.0.3.7"])(
      "serves the exempt peer %s without the header",
      (peer) => {
        expect(check("enforce").judge(request(peer))).toEqual({ verdict: "exempt", refuse: false });
      },
    );

    /** @scenario "A forged forwarding header does not make a public peer exempt" */
    it("ignores forwarding headers when judging the peer", () => {
      expect(
        check("enforce").judge(request("203.0.113.9", { "x-forwarded-for": "10.0.3.7" })),
      ).toEqual({ verdict: "missing", refuse: true });
    });

    it("refuses a request whose peer is unknown", () => {
      const unknown = { socketAddress: undefined, header: () => undefined };
      expect(check("enforce").judge(unknown).refuse).toBe(true);
    });
  });

  describe("when the mode is log", () => {
    /** @scenario "A request that would be refused is counted and served in log mode" */
    it("reports the verdict but does not refuse", () => {
      expect(check("log").judge(request("203.0.113.9"))).toEqual({
        verdict: "missing",
        refuse: false,
      });
    });
  });
});
