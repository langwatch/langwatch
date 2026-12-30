/**
 * ADR-201 §8: a read showing braided spans is audited once per actor, reader and owner per
 * window, naming the braids and never a span.
 * @see modules/authz/specs/braids.feature
 */
import { AuthzScopeNotFoundError } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { AuthzAuditTrailRepository } from "../../../../repositories/authz-audit-trail.repository.ts";
import type { LedgerBraidRow } from "../../../../repositories/authz-ledger-read.repository.ts";
import { AuthzMemoryStore } from "../../../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzAuditTrailRepository } from "../../../../repositories/memory/memory.authz-audit-trail.repository.ts";
import { AuthzBraidedReadAuditService } from "../authz-braided-read-audit.service.ts";

const ORG = "org_acme";
const READER = "proj_orchestrator";
const OWNER = "proj_specialists";
const SAM = { type: "user", id: "user_sam" } as const;
const READER_LINEAGE = {
  projectId: READER,
  organizationId: ORG,
  teamId: "team_web",
  kind: "application",
};

function braid(grantId: string, ownerProjectId: string): LedgerBraidRow {
  return {
    grantId,
    ownerProjectId,
    readerProjectId: READER,
    condition: null,
    expiresAt: null,
    createdByUserId: "user_ana",
    occurredAt: fromDate(new Date(0)),
    revokedReason: null,
    isLive: true,
    replacesGrantId: null,
    isReplaced: false,
  };
}

class UnreachableAuditTrail extends AuthzAuditTrailRepository {
  async insert(): Promise<void> {
    throw new Error("audit store unreachable");
  }
}

function setup() {
  const memory = AuthzMemoryStore.create();
  let nowMs = Date.UTC(2026, 9, 21, 12, 0, 0);
  const process = () =>
    AuthzBraidedReadAuditService.create({
      auditTrail: MemoryAuthzAuditTrailRepository.create({ memory }),
      lineage: {
        findProjectLineage: async ({ projectId }: { projectId: string }) =>
          projectId === READER ? READER_LINEAGE : null,
      } as never,
      reads: {
        findBraids: async () => [braid("grant_web", OWNER), braid("grant_billing", "proj_billing")],
      },
      now: () => nowMs,
    });
  return {
    service: process(),
    otherProcess: process(),
    rows: () => memory.auditLogs.filter((row) => row.action === "braided_spans.viewed"),
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

describe("AuthzBraidedReadAuditService", () => {
  describe("when sam opens three traces holding the same owner's spans within five minutes", () => {
    /** @scenario "A read through a braid is filed under the reader project" */
    it("writes one row naming sam, the reader, the owner and the braid, and no span", async () => {
      const { service, rows, advance } = setup();

      for (let i = 0; i < 3; i++) {
        await service.recordBraidedSpansView({
          actor: SAM,
          readerProjectId: READER,
          ownerProjectIds: [OWNER],
        });
        advance(60_000);
      }

      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toMatchObject({
        userId: "user_sam",
        organizationId: ORG,
        projectId: READER,
        metadata: {
          actor: SAM,
          readerProjectId: READER,
          ownerProjectId: OWNER,
          braidIds: ["grant_web"],
        },
      });
    });
  });

  describe("when LangWatch staff read as sam in the same five minutes", () => {
    /** @scenario "Staff acting as a reader leave a row of their own" */
    it("writes a row for sam and one for each of them, whichever process answers", async () => {
      const { service, otherProcess, rows } = setup();
      const readAs = (impersonatorId?: string) => ({
        actor: { ...SAM, ...(impersonatorId ? { impersonatorId } : {}) },
        readerProjectId: READER,
        ownerProjectIds: [OWNER],
      });

      await service.recordBraidedSpansView(readAs());
      for (const reader of [service, otherProcess]) {
        await reader.recordBraidedSpansView(readAs("staff_kit"));
        await reader.recordBraidedSpansView(readAs("staff_lou"));
      }

      expect(rows().map(({ metadata }) => [metadata.actor, metadata.impersonatorId])).toEqual([
        [SAM, undefined],
        [SAM, "staff_kit"],
        [SAM, "staff_lou"],
      ]);
    });
  });

  describe("when the window passes", () => {
    it("writes another row", async () => {
      const { service, rows, advance } = setup();
      const view = { actor: SAM, readerProjectId: READER, ownerProjectIds: [OWNER] };

      await service.recordBraidedSpansView(view);
      advance(5 * 60_000 + 1);
      await service.recordBraidedSpansView(view);

      expect(rows()).toHaveLength(2);
    });
  });

  describe("when one read shows spans of two owners", () => {
    it("writes a row per owner and none for the reader itself", async () => {
      const { service, rows } = setup();

      await service.recordBraidedSpansView({
        actor: SAM,
        readerProjectId: READER,
        ownerProjectIds: [OWNER, "proj_billing", READER, OWNER],
      });

      expect(rows().map((row) => row.metadata.ownerProjectId)).toEqual([OWNER, "proj_billing"]);
    });
  });

  describe("when the audit row cannot be written", () => {
    /** @scenario "A braided read whose audit cannot be written is refused" */
    it("refuses with an infrastructure error rather than letting the read carry on", async () => {
      const service = AuthzBraidedReadAuditService.create({
        auditTrail: new UnreachableAuditTrail(),
        lineage: { findProjectLineage: async () => READER_LINEAGE } as never,
        reads: { findBraids: async () => [braid("grant_web", OWNER)] },
      });

      const read = service.recordBraidedSpansView({
        actor: SAM,
        readerProjectId: READER,
        ownerProjectIds: [OWNER],
      });

      await expect(read).rejects.toThrow(/could not be audited/);
      await expect(read).rejects.toMatchObject({
        cause: expect.objectContaining({ message: "audit store unreachable" }),
      });
      await expect(read).rejects.not.toBeInstanceOf(HandledError);
    });
  });

  describe("when the reader project has no lineage", () => {
    it("refuses as a known denial and writes nothing", async () => {
      const { service, rows } = setup();

      await expect(
        service.recordBraidedSpansView({
          actor: SAM,
          readerProjectId: "proj_gone",
          ownerProjectIds: [OWNER],
        }),
      ).rejects.toBeInstanceOf(AuthzScopeNotFoundError);
      expect(rows()).toHaveLength(0);
    });
  });

  describe("when platform code reads", () => {
    it("writes nothing", async () => {
      const { service, rows } = setup();

      await service.recordBraidedSpansView({
        actor: { type: "internal", codePath: "trace/test" },
        readerProjectId: READER,
        ownerProjectIds: [OWNER],
      });

      expect(rows()).toHaveLength(0);
    });
  });
});
