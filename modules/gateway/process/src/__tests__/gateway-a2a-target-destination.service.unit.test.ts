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

/** A non-public URL, and the refusal reason the shared address policy logs for it. */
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
        REFUSED.flatMap(([url, reason]) => [
          ["cardUrl", url, reason] as const,
          ["upstreamUrl", url, reason] as const,
        ]),
      )(
        "refuses %s %s as %s and stores, announces and audits nothing",
        async (field, url, _reason) => {
          const { targets, audit, announced } = observed();

          await expect(
            targets.create({ ...base, projectId: "p1", name: "billing", [field]: url }),
          ).rejects.toMatchObject({
            code: "gateway_a2a_target_destination_refused",
            httpStatus: 400,
            meta: { field },
          });
          expect(await targets.list(base.organizationId)).toEqual([]);
          expect(await announced()).toEqual([]);
          expect(audit).toEqual([]);
        },
      );

      /** @scenario "An A2A target URL refusal does not say why" */
      it("names the refused URL field and the same message, never the reason", async () => {
        const { targets } = observed();

        const errors = await Promise.all(
          REFUSED.map(([url]) =>
            targets.create({ ...base, projectId: null, name: "billing", cardUrl: url }).then(
              () => ({ message: "saved", meta: undefined as unknown }),
              (caught: unknown) => caught as { message: string; meta: unknown },
            ),
          ),
        );

        expect(new Set(errors.map((error) => error.message)).size).toBe(1);
        expect(errors[0]!.message).toMatch(/^The Agent Card URL /);
        expect(errors[0]!.message).not.toMatch(/metadata|private|resolve|internal domain/i);
        for (const error of errors) expect(error.meta).toEqual({ field: "cardUrl" });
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
        REFUSED.flatMap(([url, reason]) => [
          ["cardUrl", url, reason] as const,
          ["upstreamUrl", url, reason] as const,
        ]),
      )("refuses %s %s as %s and leaves the target as it was", async (field, url, _reason) => {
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
          meta: { field },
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

      it("re-checks the stored URLs on an edit that does not send them", async () => {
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
        expect(resolve).toHaveBeenCalledWith("billing.acme.test", "A");
      });
    });

    describe("when a target saved before the check names a non-public address", () => {
      const LEGACY_URL = "http://169.254.169.254/latest/meta-data/";

      /** A row written straight to the store, as rows saved before the check were. */
      async function legacy({
        field,
        blocked,
      }: {
        field: "cardUrl" | "upstreamUrl";
        blocked: boolean;
      }) {
        const repository = MemoryGatewayA2aTargetRepository.create();
        const row = await repository.create({
          ...base,
          projectId: "p1",
          name: "legacy",
          [field]: LEGACY_URL,
          blocked,
          blockReason: blocked ? "unsafe address" : null,
        });
        const targets = service({ repository, destinationPolicy: strict });
        const ref = { id: row.id, organizationId: base.organizationId, actorUserId: "user_1" };
        return { targets, row, ref };
      }

      const refusedFor = (field: string) => ({
        code: "gateway_a2a_target_destination_refused",
        meta: { field },
      });

      describe.each(["cardUrl", "upstreamUrl"] as const)("when its %s is the bad one", (field) => {
        /** @scenario "a target saved before the address check cannot be revived by an edit" */
        it("refuses to unblock it, at the organization and at the project", async () => {
          const { targets, row, ref } = await legacy({ field, blocked: true });

          await expect(
            targets.setBlocked({ ...ref, blocked: false, blockReason: null }),
          ).rejects.toMatchObject(refusedFor(field));
          await expect(
            targets.setBlockedForProject({
              ...ref,
              projectId: "p1",
              blocked: false,
              blockReason: null,
            }),
          ).rejects.toMatchObject(refusedFor(field));
          expect(await targets.list(base.organizationId)).toEqual([row]);
        });

        /** @scenario "a target saved before the address check cannot be revived by an edit" */
        it.each([
          ["a rename", { agentName: "Renamed" }, false],
          ["a header change", { upstreamHeaders: { "X-Agent-Tenant": "t1" } }, false],
          ["an allow-list change", { allowedVirtualKeyIds: ["vk_1"] }, false],
          ["an unblock inside an edit", { blocked: false }, true],
        ])("refuses %s while the target is live", async (_edit, edit, startsBlocked) => {
          const { targets, row, ref } = await legacy({ field, blocked: startsBlocked });

          await expect(targets.update({ ...ref, ...edit })).rejects.toMatchObject(
            refusedFor(field),
          );
          expect(await targets.list(base.organizationId)).toEqual([row]);
        });

        /** @scenario "a target saved before the address check cannot be revived by an edit" */
        it("still lets an admin block it, and edit it while it stays blocked", async () => {
          const { targets, ref } = await legacy({ field, blocked: false });

          await expect(
            targets.setBlocked({ ...ref, blocked: true, blockReason: "unsafe address" }),
          ).resolves.toMatchObject({ blocked: true });
          await expect(targets.update({ ...ref, agentName: "Quarantined" })).resolves.toMatchObject(
            { agentName: "Quarantined", blocked: true },
          );
        });

        /** @scenario "a target saved before the address check cannot be revived by an edit" */
        it("saves an edit that replaces the bad URL and unblocks it", async () => {
          const { targets, ref } = await legacy({ field, blocked: true });

          await expect(
            targets.update({ ...ref, [field]: base[field], blocked: false, blockReason: null }),
          ).resolves.toMatchObject({ [field]: base[field], blocked: false });
        });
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
          meta: { field: "upstreamUrl" },
        });
      },
    );
  });
});
