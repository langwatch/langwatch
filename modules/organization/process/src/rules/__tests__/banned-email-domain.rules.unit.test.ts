/**
 * @vitest-environment node
 * @see modules/organization/specs/banned-email-domains.feature
 */
import { describe, expect, it } from "vitest";

import { bannedDomainCandidates, normaliseBannedDomain } from "../banned-email-domain.rules.ts";

const codeOf = (raw: string): string | undefined => {
  try {
    normaliseBannedDomain({ raw });
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe("normaliseBannedDomain", () => {
  /** @scenario "A domain is stored lowercase without a leading at sign, dot or trailing dot" */
  it("lowercases and strips a leading at sign, dot or wildcard and a trailing dot", () => {
    expect(normaliseBannedDomain({ raw: " @Spam-One.EXAMPLE. " })).toBe("spam-one.example");
    expect(normaliseBannedDomain({ raw: ".spam-one.example" })).toBe("spam-one.example");
    expect(normaliseBannedDomain({ raw: "*.spam-one.example" })).toBe("spam-one.example");
    expect(normaliseBannedDomain({ raw: "xn--bcher-kva.example" })).toBe("xn--bcher-kva.example");
  });

  /** @scenario "A malformed domain is refused" */
  it("refuses a name that is not a domain", () => {
    for (const raw of [
      "not a domain",
      "spam_one.example",
      "-spam.example",
      "spam-.example",
      "spam..example",
      "sam@spam.example",
      `${"a".repeat(64)}.example`,
      `${"abcdefghi.".repeat(25)}example`,
      "",
    ]) {
      expect(codeOf(raw), raw).toBe("banned_email_domain_invalid");
    }
  });

  /** @scenario "A bare suffix is refused" */
  it("refuses one label alone", () => {
    expect(codeOf("com")).toBe("banned_email_domain_bare_suffix");
    expect(codeOf("EXAMPLE.")).toBe("banned_email_domain_bare_suffix");
  });
});

describe("bannedDomainCandidates", () => {
  it("names the domain and every parent above its last label", () => {
    expect(bannedDomainCandidates({ domain: "a.b.spam-one.example" })).toEqual([
      "a.b.spam-one.example",
      "b.spam-one.example",
      "spam-one.example",
    ]);
    expect(bannedDomainCandidates({ domain: "Acme.EXAMPLE." })).toEqual(["acme.example"]);
    expect(bannedDomainCandidates({ domain: "localhost" })).toEqual([]);
  });
});
