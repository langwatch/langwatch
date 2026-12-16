import dns from "node:dns/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { EgressResolutionUnavailableError, egressRefusalReason } from "../destination-refusal.ts";
import { createSsrfUrlValidator } from "../url-validator.ts";

/**
 * Spec: modules/webhook/specs/webhook-egress.feature
 */

const strict = createSsrfUrlValidator({ blockLocal: true, allowedHosts: [] });
const permissive = createSsrfUrlValidator({ blockLocal: false, allowedHosts: [] });

function resolvesTo(records: { a?: string[]; aaaa?: string[] }) {
  vi.spyOn(dns, "resolve").mockImplementation((async (_hostname: string, recordType: string) =>
    recordType === "A" ? (records.a ?? []) : (records.aaaa ?? [])) as never);
}

/** A answers with `a`; AAAA times out. */
function oneFamilyTimesOut({ a }: { a: string[] }) {
  vi.spyOn(dns, "resolve").mockImplementation((async (_hostname: string, recordType: string) => {
    if (recordType === "A") return a;
    throw Object.assign(new Error("queryAaaa ETIMEOUT"), { code: "ETIMEOUT" });
  }) as never);
}

afterEach(() => vi.restoreAllMocks());

describe("the SSRF address policy", () => {
  describe("given a policy that blocks local addresses", () => {
    /** @scenario "A hostname that resolves into a private range is refused" */
    it("refuses a hostname that resolves into a private range", async () => {
      resolvesTo({ a: ["10.0.5.3"] });

      await expect(strict("https://internal.example.com/hook")).rejects.toMatchObject({
        reason: "private_address",
      });
    });

    /** @scenario "A hostname that resolves into a private range is refused" */
    it("admits a public hostname and pins the address it resolved to", async () => {
      resolvesTo({ a: ["93.184.216.34"] });

      await expect(strict("https://example.com/hook")).resolves.toMatchObject({
        type: "resolved",
        hostname: "example.com",
        port: 443,
        protocol: "https:",
        path: "/hook",
        resolvedIp: "93.184.216.34",
      });
    });

    /** @scenario "A hostname that resolves into a private range is refused" */
    it("refuses a name it cannot resolve at all rather than connecting blind", async () => {
      resolvesTo({});

      await expect(strict("https://nowhere.example.com/hook")).rejects.toMatchObject({
        reason: "unresolvable_host",
      });
    });

    /** @scenario "A resolver that fails to answer is not a refusal" */
    it.each(["ETIMEOUT", "ESERVFAIL", "ECONNREFUSED"])(
      "answers a resolver failure (%s) with a retryable resolution error, not a refusal",
      async (code) => {
        vi.spyOn(dns, "resolve").mockRejectedValue(
          Object.assign(new Error(`queryA ${code} flaky.example.com`), { code }),
        );

        const error = await strict("https://flaky.example.com/hook").catch((e: unknown) => e);

        expect(error).toBeInstanceOf(EgressResolutionUnavailableError);
        expect(egressRefusalReason(error)).toBeUndefined();
      },
    );

    /** @scenario "A resolver that fails to answer is not a refusal" */
    it("judges the family that answered when the other one fails to", async () => {
      oneFamilyTimesOut({ a: ["10.0.5.3"] });
      await expect(strict("https://internal.example.com/hook")).rejects.toMatchObject({
        reason: "private_address",
      });

      oneFamilyTimesOut({ a: ["93.184.216.34"] });
      await expect(strict("https://example.com/hook")).resolves.toMatchObject({
        type: "resolved",
        resolvedIp: "93.184.216.34",
      });
    });

    /** @scenario "A resolver that fails to answer is not a refusal" */
    it("still refuses a name the resolver says does not exist", async () => {
      vi.spyOn(dns, "resolve").mockRejectedValue(
        Object.assign(new Error("queryA ENOTFOUND nowhere.example.com"), { code: "ENOTFOUND" }),
      );

      await expect(strict("https://nowhere.example.com/hook")).rejects.toMatchObject({
        reason: "unresolvable_host",
      });
    });

    /** @scenario "A private or loopback address is refused terminally" */
    it.each([
      "127.0.0.1",
      "10.0.5.3",
      "192.168.1.1",
      "172.16.0.1",
      "0.0.0.0",
      "100.64.0.1",
      "198.18.0.1",
      "192.0.2.1",
      "224.0.0.1",
      "240.0.0.1",
    ])("refuses the IP literal %s", async (host) => {
      await expect(strict(`https://${host}/hook`)).rejects.toMatchObject({
        reason: "private_address",
      });
    });

    /** @scenario "A bracketed IPv6 private literal is judged as the address it is" */
    it.each(["::1", "fc00::1", "fe80::1", "2001:db8::1"])(
      "refuses the bracketed IPv6 literal %s as the private address it is",
      async (host) => {
        const resolve = vi.spyOn(dns, "resolve");

        await expect(strict(`https://[${host}]/hook`)).rejects.toMatchObject({
          reason: "private_address",
        });
        expect(resolve).not.toHaveBeenCalled();
      },
    );

    /** @scenario "An admitted bracketed IPv6 host keeps its brackets for the request" */
    it("admits a public IPv6 literal and keeps the brackets for the request line", async () => {
      await expect(strict("https://[2606:4700:4700::1111]/hook")).resolves.toMatchObject({
        type: "resolved",
        hostname: "[2606:4700:4700::1111]",
        resolvedIp: "2606:4700:4700::1111",
      });
    });
  });

  describe("given a policy that allows local addresses", () => {
    /** @scenario "A cloud metadata host is refused whatever the local-address policy says" */
    it.each([
      "169.254.169.254",
      "169.254.170.2",
      "168.63.129.16",
      "metadata",
      "metadata.google.internal",
    ])("still refuses the metadata endpoint %s", async (host) => {
      await expect(permissive(`http://${host}/latest/meta-data/`)).rejects.toMatchObject({
        reason: "metadata_endpoint",
      });
    });

    /**
     * The brackets come off before the host is judged, so the classifier sees
     * the address rather than a spelling: the IPv6 endpoint and the IPv4-mapped
     * rendering of the IPv4 one are the same refusal as the plain form.
     */
    /** @scenario "A bracketed IPv6 metadata literal is refused with local calls allowed" */
    it.each(["fd00:ec2::254", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe"])(
      "refuses the bracketed metadata literal [%s] under either policy",
      async (host) => {
        resolvesTo({});

        await expect(permissive(`http://[${host}]/latest/`)).rejects.toMatchObject({
          reason: "metadata_endpoint",
        });
        await expect(strict(`http://[${host}]/latest/`)).rejects.toMatchObject({
          reason: "metadata_endpoint",
        });
      },
    );

    /** @scenario "A hostname that resolves to the metadata address is refused with local calls allowed" */
    it.each(["169.254.169.254", "169.254.170.2", "168.63.129.16"])(
      "refuses a hostname whose records answer with the metadata address %s",
      async (address) => {
        resolvesTo({ a: [address] });

        await expect(
          permissive("http://imds.attacker.example/latest/meta-data/"),
        ).rejects.toMatchObject({ reason: "metadata_endpoint" });
      },
    );

    /** @scenario "A hostname that resolves to the metadata address is refused with local calls allowed" */
    it("refuses a name whose AAAA record is the IPv6 metadata endpoint", async () => {
      resolvesTo({ a: ["93.184.216.34"], aaaa: ["fd00:ec2::254"] });

      await expect(permissive("http://imds.attacker.example/latest/")).rejects.toMatchObject({
        reason: "metadata_endpoint",
      });
    });

    /** @scenario "A cloud metadata host is refused whatever the local-address policy says" */
    it.each([
      ["s3.amazonaws.com", "cloud_internal_domain"],
      ["ip-10-0-0-1.eu-central-1.compute.internal", "cloud_internal_domain"],
      ["receiver.local", "on_premise_domain"],
      ["service.internal", "cloud_internal_domain"],
    ])("still refuses the cloud-internal domain %s", async (host, reason) => {
      await expect(permissive(`https://${host}/hook`)).rejects.toMatchObject({ reason });
    });

    /** @scenario "A hostname that resolves into a private range is refused" */
    it("admits a loopback literal, which is what relaxing the policy is for", async () => {
      await expect(permissive("http://127.0.0.1:4101/hook")).resolves.toMatchObject({
        type: "resolved",
        resolvedIp: "127.0.0.1",
        port: 4101,
      });
    });

    /** @scenario "A hostname that resolves into a private range is refused" */
    it("reports an unresolvable name rather than refusing it", async () => {
      resolvesTo({});

      await expect(permissive("http://nowhere.example.test/hook")).resolves.toMatchObject({
        type: "unresolved",
        reason: "no-records",
      });
    });
  });

  describe("given a policy that allowlists a host by name", () => {
    /** @scenario "An allowlisted host never bypasses the metadata refusal" */
    it("never lets the allowlist reach a metadata endpoint", async () => {
      const validator = createSsrfUrlValidator({
        blockLocal: true,
        allowedHosts: ["169.254.169.254"],
      });

      await expect(validator("http://169.254.169.254/latest/meta-data/")).rejects.toMatchObject({
        reason: "metadata_endpoint",
      });
    });

    /** @scenario "An allowlisted host never bypasses the metadata refusal" */
    it("still refuses a metadata answer when the other address family fails to answer", async () => {
      const validator = createSsrfUrlValidator({
        blockLocal: true,
        allowedHosts: ["imds.example.com"],
      });
      oneFamilyTimesOut({ a: ["169.254.169.254"] });

      await expect(validator("http://imds.example.com/")).rejects.toMatchObject({
        reason: "metadata_endpoint",
      });
    });

    /** @scenario "An allowlisted host never bypasses the metadata refusal" */
    it("does let it reach an ordinary private address, case-insensitively", async () => {
      const validator = createSsrfUrlValidator({
        blockLocal: true,
        allowedHosts: [" Internal.Example.Com "],
      });
      resolvesTo({ a: ["10.0.5.3"] });

      await expect(validator("https://internal.example.com/hook")).resolves.toMatchObject({
        type: "allowlisted",
      });
    });
  });

  describe("given a policy that admits named AWS service hosts", () => {
    const aws = createSsrfUrlValidator({
      blockLocal: true,
      allowedHosts: [],
      allowAwsServiceHosts: true,
    });
    const vpce = "https://vpce-0a1b2c3d-x1y2z3.sqs.eu-west-1.vpce.amazonaws.com/";

    it("admits a VPC endpoint that resolves to a public address and pins it", async () => {
      resolvesTo({ a: ["52.95.110.10"] });

      await expect(aws(vpce)).resolves.toMatchObject({
        type: "resolved",
        resolvedIp: "52.95.110.10",
      });
    });

    it("still refuses the same host by default", async () => {
      resolvesTo({ a: ["52.95.110.10"] });

      await expect(strict(vpce)).rejects.toMatchObject({ reason: "cloud_internal_domain" });
    });

    it.each([
      ["a private address", "10.0.5.3", "private_address"],
      ["loopback", "127.0.0.1", "private_address"],
      ["the metadata endpoint", "169.254.169.254", "metadata_endpoint"],
    ])("refuses an AWS host that resolves to %s", async (_, address, reason) => {
      resolvesTo({ a: [address] });

      await expect(aws(vpce)).rejects.toMatchObject({ reason });
    });

    it("keeps refusing EC2 internal names", async () => {
      resolvesTo({ a: ["52.95.110.10"] });

      await expect(aws("https://ip-10-0-0-1.eu-west-1.compute.internal/")).rejects.toMatchObject({
        reason: "cloud_internal_domain",
      });
    });
  });

  describe("given a destination that is not http or https at all", () => {
    /** @scenario "Only https on the default port is admitted" */
    it("refuses the scheme before anything else is considered", async () => {
      await expect(strict("ftp://example.com/hook")).rejects.toThrow(/Unsupported protocol/i);
      await expect(strict("not a url")).rejects.toThrow(/Invalid URL format/i);
    });
  });
});
