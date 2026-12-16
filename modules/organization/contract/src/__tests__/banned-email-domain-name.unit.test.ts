/**
 * @vitest-environment node
 * @see modules/organization/specs/banned-email-domains.feature
 */
import { describe, expect, it } from "vitest";

import { canonicalBannedDomain, normaliseBannedDomain } from "../banned-email-domains.ts";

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

  /** @scenario "A Unicode domain is stored and matched in its ASCII form" */
  it("stores a Unicode domain as its punycode", () => {
    expect(normaliseBannedDomain({ raw: "Bücher.example" })).toBe("xn--bcher-kva.example");
    expect(normaliseBannedDomain({ raw: "mail.münchen.example" })).toBe(
      "mail.xn--mnchen-3ya.example",
    );
    expect(normaliseBannedDomain({ raw: "日本語.example" })).toBe("xn--wgv71a119e.example");
    expect(normaliseBannedDomain({ raw: "例え.テスト.example" })).toBe(
      "xn--r8jz45g.xn--zckzah.example",
    );
    expect(normaliseBannedDomain({ raw: "ｓpam-one.example" })).toBe("spam-one.example");
    expect(normaliseBannedDomain({ raw: "spam-one。example" })).toBe("spam-one.example");
  });

  it("looks a stored domain up without the ban's refusals", () => {
    expect(canonicalBannedDomain({ raw: " @Gmail.COM. " })).toBe("gmail.com");
    expect(canonicalBannedDomain({ raw: "*.co.uk" })).toBe("co.uk");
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

  /** @scenario "A common public suffix is refused" */
  it("refuses a common two-label public suffix, and admits a domain below it", () => {
    for (const raw of ["co.uk", "*.CO.UK", "com.au", "co.jp", "com.br"]) {
      expect(codeOf(raw), raw).toBe("banned_email_domain_bare_suffix");
    }
    expect(normaliseBannedDomain({ raw: "spam-one.co.uk" })).toBe("spam-one.co.uk");
  });

  /** @scenario "A consumer mail provider is refused" */
  it("refuses a consumer mail provider, and admits a look-alike of one", () => {
    for (const raw of ["gmail.com", "Outlook.com", "@icloud.com", "*.yahoo.co.uk"]) {
      expect(codeOf(raw), raw).toBe("banned_email_domain_mail_provider");
    }
    expect(normaliseBannedDomain({ raw: "spam-gmail.com" })).toBe("spam-gmail.com");
  });
});
