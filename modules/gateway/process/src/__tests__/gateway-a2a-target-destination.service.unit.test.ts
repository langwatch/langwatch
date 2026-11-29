/** Save-time address refusals on an A2A target's upstream and Agent Card URLs. */
import dns from "node:dns/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppendGatewayAuditInput } from "../repositories/gateway-audit.repository.ts";
import { MemoryGatewayA2aTargetRepository } from "../repositories/memory/memory.gateway-a2a-target.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../repositories/memory/memory.gateway-change-event.repository.ts";
import {
  a2aTargetBase as base,
  a2aTargetService as service,
} from "./support/a2a-target.fixture.ts";

/** What each name resolves to here; any other name has no records. */
const RECORDS: Record<string, { A?: string[]; AAAA?: string[] }> = {
  "billing.acme.test": { A: ["93.184.216.34"] },
  localhost: { A: ["127.0.0.1"], AAAA: ["::1"] },
  "127.0.0.1.nip.io": { A: ["127.0.0.1"] },
  "10.0.0.5.nip.io": { A: ["10.0.0.5"] },
  "mixed.acme.test": { A: ["93.184.216.34", "192.168.1.10"] },
  "metadata-alias.acme.test": { A: ["169.254.169.254"] },
  "agents.on-prem.acme.test": { A: ["10.1.2.3"] },
};

beforeEach(() => {
  vi.spyOn(dns, "resolve").mockImplementation((async (
    hostname: string,
    recordType: "A" | "AAAA",
  ) => {
    const records = RECORDS[hostname]?.[recordType];
    if (!records)
      throw Object.assign(new Error(`queryA ENOTFOUND ${hostname}`), { code: "ENOTFOUND" });
    return records;
  }) as never);
});

afterEach(() => vi.restoreAllMocks());

const strict: { blockLocal: boolean; allowedHosts: string[] } = {
  blockLocal: true,
  allowedHosts: [],
};

/** A non-public URL, and the refusal reason the shared address policy gives it. */
const REFUSED: [url: string, refusal: string][] = [
  ["http://169.254.169.254/latest/meta-data/", "metadata_endpoint"],
  ["http://[::ffff:169.254.169.254]/latest/meta-data/", "metadata_endpoint"],
  ["http://metadata.google.internal/computeMetadata/v1/", "metadata_endpoint"],
  ["https://metadata-alias.acme.test/", "metadata_endpoint"],
  ["https://localhost", "private_address"],
  ["https://[::1]/a2a", "private_address"],
  ["https://[::ffff:7f00:1]/a2a", "private_address"],
  ["http://0.0.0.0/a2a", "private_address"],
  ["http://2130706433/a2a", "private_address"],
  ["http://172.17.0.1/a2a", "private_address"],
  ["http://10.0.0.5/a2a", "private_address"],
  ["https://127.0.0.1.nip.io/a2a", "private_address"],
  ["https://mixed.acme.test/a2a", "private_address"],
  ["https://langwatch-internal", "unresolvable_host"],
  ["https://agents.svc.cluster.local/a2a", "on_premise_domain"],
];

/** The service with a change feed and an audit log the test can read back. */
function observed(destinationPolicy = strict) {
  const changeEvents = MemoryGatewayChangeEventsRepository.create();
  const repository = MemoryGatewayA2aTargetRepository.create();
  const audit: AppendGatewayAuditInput[] = [];
  const targets = service({
    changeEvents,
    repository,
    destinationPolicy,
    auditLog: { append: async (row) => void audit.push(row) },
  });
  const announced = async () => (await changeEvents.since(base.organizationId, 0n)).events;
  return { targets, audit, announced };
}

describe("GatewayA2aTargetService save-time address check", () => {
  describe("when the deployment refuses non-public addresses", () => {
    describe("when a target is created", () => {
      /** @scenario "a target URL that reaches a non-public address is refused at save time" */
      it.each(
        REFUSED.flatMap(([url, refusal]) => [
          ["cardUrl", url, refusal] as const,
          ["upstreamUrl", url, refusal] as const,
        ]),
      )(
        "refuses %s %s as %s and stores, announces and audits nothing",
        async (field, url, refusal) => {
          const { targets, audit, announced } = observed();

          await expect(
            targets.create({ ...base, projectId: "p1", name: "billing", [field]: url }),
          ).rejects.toMatchObject({
            code: "gateway_a2a_target_destination_refused",
            httpStatus: 400,
            meta: { field, refusal },
          });
          expect(await targets.list(base.organizationId)).toEqual([]);
          expect(await announced()).toEqual([]);
          expect(audit).toEqual([]);
        },
      );

      it("names the refused URL field and the reason in the message", async () => {
        const { targets } = observed();

        const error: unknown = await targets
          .create({ ...base, projectId: null, name: "billing", cardUrl: "http://169.254.169.254/" })
          .catch((caught: unknown) => caught);

        expect(error).toMatchObject({ message: expect.stringMatching(/^The Agent Card URL /) });
        expect(error).toMatchObject({ message: expect.stringContaining("metadata") });
      });

      it("saves a target whose URLs resolve only to public addresses", async () => {
        const { targets } = observed();

        await expect(
          targets.create({ ...base, projectId: "p1", name: "billing" }),
        ).resolves.toMatchObject({ upstreamUrl: base.upstreamUrl });
      });
    });

    describe("when a saved target is edited", () => {
      /** @scenario "a target URL that reaches a non-public address is refused at save time" */
      it.each(
        REFUSED.flatMap(([url, refusal]) => [
          ["cardUrl", url, refusal] as const,
          ["upstreamUrl", url, refusal] as const,
        ]),
      )("refuses %s %s as %s and leaves the target as it was", async (field, url, refusal) => {
        const { targets, audit, announced } = observed();
        const saved = await targets.create({ ...base, projectId: "p1", name: "billing" });
        const auditBefore = audit.length;
        const announcedBefore = (await announced()).length;

        await expect(
          targets.update({
            id: saved.id,
            organizationId: base.organizationId,
            actorUserId: "user_1",
            [field]: url,
          }),
        ).rejects.toMatchObject({
          code: "gateway_a2a_target_destination_refused",
          meta: { field, refusal },
        });
        await expect(
          targets.updateForProject({
            id: saved.id,
            organizationId: base.organizationId,
            projectId: "p1",
            actorUserId: "user_1",
            [field]: url,
          }),
        ).rejects.toMatchObject({ code: "gateway_a2a_target_destination_refused" });
        expect(await targets.list(base.organizationId)).toEqual([saved]);
        expect(audit).toHaveLength(auditBefore);
        expect(await announced()).toHaveLength(announcedBefore);
      });

      it("edits a target without checking URLs the edit does not send", async () => {
        const { targets } = observed();
        const saved = await targets.create({ ...base, projectId: "p1", name: "billing" });
        const resolve = vi.mocked(dns.resolve);
        resolve.mockClear();

        await expect(
          targets.update({
            id: saved.id,
            organizationId: base.organizationId,
            actorUserId: "user_1",
            agentName: "Renamed",
          }),
        ).resolves.toMatchObject({ agentName: "Renamed" });
        expect(resolve).not.toHaveBeenCalled();
      });
    });

    /** @scenario "the save-time address check follows the deployment outbound policy" */
    it("saves a host the deployment allows by name though it resolves to a private address", async () => {
      const { targets } = observed({
        blockLocal: true,
        allowedHosts: ["agents.on-prem.acme.test"],
      });

      await expect(
        targets.create({
          ...base,
          projectId: "p1",
          name: "billing",
          cardUrl: "https://agents.on-prem.acme.test/.well-known/agent-card.json",
          upstreamUrl: "https://agents.on-prem.acme.test/a2a",
        }),
      ).resolves.toMatchObject({ upstreamUrl: "https://agents.on-prem.acme.test/a2a" });
    });
  });

  describe("when the deployment allows non-public addresses", () => {
    const relaxed = { blockLocal: false, allowedHosts: [] };

    /** @scenario "the save-time address check follows the deployment outbound policy" */
    it.each([
      "http://10.0.0.5/a2a",
      "https://10.0.0.5.nip.io/a2a",
      "https://langwatch-internal/a2a",
    ])("saves a target at %s", async (url) => {
      const { targets } = observed(relaxed);

      await expect(
        targets.create({
          ...base,
          projectId: "p1",
          name: "billing",
          cardUrl: url,
          upstreamUrl: url,
        }),
      ).resolves.toMatchObject({ upstreamUrl: url });
    });

    /** @scenario "the save-time address check follows the deployment outbound policy" */
    it.each(["http://169.254.169.254/latest/meta-data/", "https://metadata-alias.acme.test/"])(
      "still refuses the metadata endpoint %s",
      async (url) => {
        const { targets } = observed(relaxed);

        await expect(
          targets.create({ ...base, projectId: "p1", name: "billing", upstreamUrl: url }),
        ).rejects.toMatchObject({
          code: "gateway_a2a_target_destination_refused",
          meta: { field: "upstreamUrl", refusal: "metadata_endpoint" },
        });
      },
    );
  });
});
