import dns from "node:dns/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EGRESS_DESTINATION_REFUSED_MESSAGE,
  EgressDestinationRefusedError,
  egressRefusalReason,
} from "../destination-refusal.ts";
import { createSsrfUrlValidator } from "../url-validator.ts";

/**
 * Spec: specs/security/ssrf-blocking.feature
 */

function resolvesTo(addresses: string[]) {
  vi.spyOn(dns, "resolve").mockImplementation((async (_hostname: string, recordType: string) =>
    recordType === "A" ? addresses : []) as never);
}

async function refusalFor({ url, blockLocal }: { url: string; blockLocal: boolean }) {
  const validate = createSsrfUrlValidator({ blockLocal, allowedHosts: [] });
  return validate(url).then(
    () => undefined,
    (refusal: unknown) => refusal,
  );
}

async function reasonFor(input: { url: string; blockLocal: boolean }) {
  return egressRefusalReason(await refusalFor(input));
}

afterEach(() => vi.restoreAllMocks());

describe("the address policy refusal", () => {
  /** @scenario "The address policy refuses an unresolvable name, a private address and an internal domain alike" */
  it.each([
    [
      "an AWS load balancer name",
      "http://abc.eu-central-1.elb.amazonaws.com/v1",
      false,
      "cloud_internal_domain",
    ],
    ["a .local name", "http://llm.corp.local/v1", false, "on_premise_domain"],
    ["a private literal under blockLocal", "http://10.0.5.3/v1", true, "private_address"],
    ["the metadata address", "http://169.254.169.254/", false, "metadata_endpoint"],
    ["a malformed URL", "not a url", false, "invalid_url"],
  ] as const)("names the reason for %s", async (_, url, blockLocal, reason) => {
    await expect(reasonFor({ url, blockLocal })).resolves.toBe(reason);
  });

  it("names a private address for a name that resolves into a private range", async () => {
    resolvesTo(["10.0.5.3"]);
    await expect(
      reasonFor({ url: "http://internal.example.com/", blockLocal: true }),
    ).resolves.toBe("private_address");
  });

  describe("when the reasons differ", () => {
    /** @scenario "The address policy refuses an unresolvable name, a private address and an internal domain alike" */
    it.each([
      ["a name that does not resolve", "http://nowhere.example.com/", [], "unresolvable_host"],
      [
        "a name resolving privately",
        "http://internal.example.com/",
        ["10.0.5.3"],
        "private_address",
      ],
      ["a private literal", "http://10.0.5.3/", [], "private_address"],
      ["a cloud internal domain", "http://abc.elb.amazonaws.com/", [], "cloud_internal_domain"],
      ["a .local name", "http://llm.corp.local/", [], "on_premise_domain"],
      ["the metadata address", "http://169.254.169.254/", [], "metadata_endpoint"],
      [
        "a name resolving to metadata",
        "http://imds.example.com/",
        ["169.254.169.254"],
        "metadata_endpoint",
      ],
    ] as const)("answers %s with the one refusal message", async (_, url, addresses, reason) => {
      resolvesTo([...addresses]);
      const refusal = await refusalFor({ url, blockLocal: true });

      expect(refusal).toBeInstanceOf(EgressDestinationRefusedError);
      expect(egressRefusalReason(refusal)).toBe(reason);
      expect((refusal as Error).message).toBe(EGRESS_DESTINATION_REFUSED_MESSAGE);
    });

    /** @scenario "The address policy refuses an unresolvable name, a private address and an internal domain alike" */
    it("keeps the reason and the hostname out of the message", async () => {
      resolvesTo([]);
      const refusal = (await refusalFor({
        url: "http://nowhere.example.com/",
        blockLocal: true,
      })) as Error;

      expect(refusal.message).not.toMatch(/nowhere|resolve|private|internal|metadata/i);
    });
  });

  it("is not a policy refusal for an ordinary error", () => {
    expect(egressRefusalReason(new Error("socket hang up"))).toBeUndefined();
  });
});
