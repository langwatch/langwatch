/**
 * @vitest-environment node
 * @see modules/organization/specs/banned-email-domains.feature
 */
import { describe, expect, it } from "vitest";

import { bannedDomainCandidates } from "../banned-email-domain.rules.ts";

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

  it("asks for a Unicode domain and its parents in ASCII", () => {
    expect(bannedDomainCandidates({ domain: "mail.Bücher.example" })).toEqual([
      "mail.xn--bcher-kva.example",
      "xn--bcher-kva.example",
    ]);
  });
});
