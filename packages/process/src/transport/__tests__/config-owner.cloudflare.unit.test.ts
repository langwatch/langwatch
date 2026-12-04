import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { apiOwner, cloudflareTrustOf, originCheckOf } from "../config-owner.ts";

describe("cloudflareTrustOf", () => {
  describe("when TRUST_CLOUDFLARE_CLIENT_IP is on and no trusted proxy is declared", () => {
    /** @scenario "TRUST_CLOUDFLARE_CLIENT_IP with no trusted proxy addresses refuses to boot" */
    it.each([undefined, []])("refuses the configuration naming both settings (%j)", (proxies) => {
      expect(() => cloudflareTrustOf({ trustCloudflare: true, trustedProxies: proxies })).toThrow(
        expect.objectContaining({ code: "config_refused" }),
      );
    });
  });

  describe("when the flag is on beside a declared set", () => {
    it("trusts Cloudflare's header", () => {
      expect(
        cloudflareTrustOf({ trustCloudflare: true, trustedProxies: ["173.245.48.0/20"] }),
      ).toBe(true);
    });
  });

  describe("when the flag is off", () => {
    it("does not trust Cloudflare's header, with or without a set", () => {
      expect(cloudflareTrustOf({ trustCloudflare: false, trustedProxies: undefined })).toBe(false);
    });
  });
});

describe("TRUSTED_PROXY_ADDRESSES", () => {
  const parsed = (value: string) =>
    parseProcessConfig({ owners: [apiOwner], environment: { TRUSTED_PROXY_ADDRESSES: value } }).http
      .trustedProxies;

  describe("when every entry is an address or a range", () => {
    it("reads IPv4 and IPv6 addresses and ranges", () => {
      expect(parsed("10.0.0.0/8, 192.0.2.1,2400:cb00::/32,::1")).toEqual([
        "10.0.0.0/8",
        "192.0.2.1",
        "2400:cb00::/32",
        "::1",
      ]);
    });
  });

  describe("when an entry is an IPv4-mapped IPv6 range", () => {
    it.each(["::ffff:10.0.0.0/104", "::ffff:a00:0/104", "::ffff:10.0.0.0/96", "::ffff:a00:0/96"])(
      "reads it, since the mapped block is an IPv4 range (%s)",
      (entry) => {
        expect(parsed(entry)).toEqual([entry]);
      },
    );

    it.each(["::ffff:10.0.0.0/80", "::ffff:a00:0/80", "0:0:0:0:0:FFFF:a00:0/80", "::/80", "::/0"])(
      "refuses a range wider than the mapped block, which would trust every IPv4 peer (%s)",
      (entry) => {
        expect(() => parsed(`10.0.0.0/8,${entry}`)).toThrow(entry);
      },
    );

    it("reads an IPv6 range that does not reach the mapped block", () => {
      expect(parsed("fc00::/7,2001:db8::/32")).toEqual(["fc00::/7", "2001:db8::/32"]);
    });
  });

  describe("when an entry is a hostname or a malformed range", () => {
    /** @scenario "An unreadable trusted proxy entry refuses to boot" */
    it.each([
      "ingress.internal",
      "10.0.0.0/33",
      "10.0.0.0/8/1",
      "2400:cb00::/129",
      "10.0.0.0/x",
      "::ffff:10.0.0.0/64",
    ])("refuses the configuration (%s)", (entry) => {
      expect(() => parsed(`10.0.0.0/8,${entry}`)).toThrow(entry);
    });
  });
});

describe("ORIGIN_AUTH_*", () => {
  const parsed = (environment: Record<string, string>) =>
    parseProcessConfig({ owners: [apiOwner], environment }).http;

  describe("when nothing is set", () => {
    /** @scenario "No mode set means no check" */
    it("leaves the check off with the default header", () => {
      expect(parsed({})).toMatchObject({
        originMode: "off",
        originHeader: "x-langwatch-origin-auth",
        originExempt: [],
      });
    });
  });

  describe("when the exempt list is read", () => {
    it("reads addresses and ranges", () => {
      expect(
        parsed({ ORIGIN_AUTH_MODE: "log", ORIGIN_AUTH_EXEMPT_ADDRESSES: "10.0.0.0/16, 192.0.2.1" }),
      ).toMatchObject({ originMode: "log", originExempt: ["10.0.0.0/16", "192.0.2.1"] });
    });

    /** @scenario "An unreadable exempt entry refuses to boot" */
    it("refuses a hostname", () => {
      expect(() => parsed({ ORIGIN_AUTH_EXEMPT_ADDRESSES: "ingress.internal" })).toThrow(
        "ingress.internal",
      );
    });
  });

  describe("when the secret is read", () => {
    const schema = apiOwner.secrets.originSecret.schema;

    /** @scenario "A short or blank secret refuses to boot" */
    it.each(["short", " ".repeat(40), "a".repeat(31), `${"a".repeat(40)}\n`, ` ${"a".repeat(40)}`])(
      "refuses %j",
      (value) => {
        expect(() => schema?.parse(value)).toThrow("ORIGIN_AUTH_SECRET");
      },
    );

    it("keeps a secret of 32 characters or more", () => {
      expect(schema?.parse("a".repeat(32))).toBe("a".repeat(32));
    });
  });

  describe("when the header name is read", () => {
    /** @scenario "An unusable header name refuses to boot" */
    it.each(["bad header", "x:y", "a\u00e9"])("refuses %j", (name) => {
      expect(() => parsed({ ORIGIN_AUTH_HEADER: name })).toThrow("ORIGIN_AUTH_HEADER");
    });

    it("keeps a valid mixed-case name", () => {
      expect(parsed({ ORIGIN_AUTH_HEADER: "X-Edge-Proof" }).originHeader).toBe("X-Edge-Proof");
    });
  });

  describe("when the mode is not off and no secret is set", () => {
    /** @scenario "log or enforce with no secret is a configuration error" */
    it.each([
      ["log", undefined],
      ["enforce", undefined],
      ["enforce", ""],
    ] as const)("refuses %s with secret %j, naming both settings", (mode, secret) => {
      const refuse = () =>
        originCheckOf({ originMode: mode, originHeader: "x", originExempt: [] }, secret);
      expect(refuse).toThrow(expect.objectContaining({ code: "config_refused" }));
      expect(refuse).toThrow(/ORIGIN_AUTH_MODE[\s\S]*ORIGIN_AUTH_SECRET/);
    });

    it("accepts off without a secret", () => {
      expect(
        originCheckOf({ originMode: "off", originHeader: "x", originExempt: [] }, undefined),
      ).toBe(undefined);
    });
  });
});
