/**
 * What a downloaded audit report says — the half of the export decided in
 * this package. The other half (bytes reaching disk) is pinned in
 * `apps/ui/tests/ui-file-download.unit.test.ts`. Spec: specs/audit-log/audit-log.feature.
 */

import type { WireOf } from "@langwatch/api/web";
import type { EnrichedAuditLog as StoredEnrichedAuditLog } from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

/** An audit row as the browser receives it: its instant is an ISO string. */
type EnrichedAuditLog = WireOf<StoredEnrichedAuditLog>;
import { Temporal } from "@langwatch/time";

import {
  auditLogCsvRow,
  auditLogCsvTable,
  auditLogExportOffsets,
  auditLogFileName,
  AUDIT_LOG_CSV_FIELDS,
  CSV_JSON_CAP,
  truncateJsonForCsv,
} from "../audit-log-export.ts";
import { AUDIT_DETAILS_HIDDEN } from "../audit-log-rows.ts";

function row(overrides: Partial<EnrichedAuditLog> = {}): EnrichedAuditLog {
  return {
    id: "audit-1",
    createdAt: "2026-03-04T09:30:00.000Z",
    userId: "user-1",
    organizationId: "org-1",
    projectId: "proj-1",
    action: "gateway.virtual_key.created",
    payload: null,
    ipAddress: "203.0.113.9",
    userAgent: "Mozilla/5.0",
    error: null,
    args: null,
    user: { id: "user-1", name: "Alice", email: "alice@example.com" },
    project: { id: "proj-1", name: "Web App" },
    source: "gateway",
    targetKind: "virtual_key",
    targetId: "vk_abcdefghijklmnopqrstuvwxyz",
    before: null,
    after: { rateLimit: "500/m" },
    actorUserId: null,
    actorUser: null,
    channel: "app",
    apiKeyId: null,
    staffAccess: null,
    targetName: null,
    ...overrides,
  };
}

describe("given a JSON column bound for a CSV cell", () => {
  describe("when the value is absent", () => {
    /** @scenario An exported report caps its JSON columns and says when it did */
    it("writes an empty cell rather than the string null", () => {
      expect(truncateJsonForCsv(null)).toBe("");
      expect(truncateJsonForCsv(void 0)).toBe("");
    });
  });

  describe("when the value fits under the cap", () => {
    /** @scenario An exported report caps its JSON columns and says when it did */
    it("writes it whole", () => {
      expect(truncateJsonForCsv({ limitUsd: 500 })).toBe('{"limitUsd":500}');
    });
  });

  describe("when the value is longer than the cap", () => {
    /** @scenario An exported report caps its JSON columns and says when it did */
    it("clips it and marks the cell as clipped", () => {
      const long = truncateJsonForCsv({ blob: "x".repeat(CSV_JSON_CAP * 2) });

      expect(long.length).toBeGreaterThan(CSV_JSON_CAP);
      expect(long.startsWith('{"blob":"xxxx')).toBe(true);
      expect(long).toMatch(/…\[truncated \d+ chars\]$/);
    });

    /**
     * A clipped cell and an empty one look identical without the marker, and a
     * reviewer reading a blank `after` column would conclude the change set
     * nothing.
     */
    /** @scenario An exported report caps its JSON columns and says when it did */
    it("says how many characters it dropped", () => {
      const value = { blob: "x".repeat(CSV_JSON_CAP) };
      const rendered = JSON.stringify(value);

      expect(truncateJsonForCsv(value)).toContain(
        `[truncated ${rendered.length - CSV_JSON_CAP} chars]`,
      );
    });
  });
});

describe("given one audit row bound for a report", () => {
  describe("when it is rendered", () => {
    /** @scenario An exported report carries the same columns the table shows */
    it("carries every column the table shows, in the header's order", () => {
      const rendered = auditLogCsvRow(row());

      expect(rendered).toHaveLength(AUDIT_LOG_CSV_FIELDS.length);
      expect(rendered[0]).toBe("2026-03-04T09:30:00.000Z");
      expect(rendered[1]).toBe("gateway");
      expect(rendered[2]).toBe("Alice");
      expect(rendered[3]).toBe("alice@example.com");
      expect(rendered[4]).toBe("gateway.virtual_key.created");
      expect(rendered[5]).toBe("virtual_key");
      expect(rendered[7]).toBe("Web App");
      expect(rendered[13]).toBe('{"rateLimit":"500/m"}');
    });
  });

  describe("when the row was written by a system actor", () => {
    /** @scenario An exported report names a system-written row without inventing an actor */
    it("leaves the actor columns empty rather than inventing a name", () => {
      const rendered = auditLogCsvRow(row({ userId: null, user: null }));

      expect(rendered[2]).toBe("");
      expect(rendered[3]).toBe("");
    });
  });

  describe("when LangWatch staff wrote it", () => {
    /** @scenario An exported report keeps the LangWatch staff identity */
    it("keeps the staff principal, approver, revoker and reason", () => {
      const rendered = auditLogCsvRow(
        row({
          action: "staffAccess.revoked",
          userId: "u_o",
          user: { id: "u_o", name: "Olivia", email: "olivia@langwatch.ai" },
          actorUserId: "u_p",
          actorUser: { id: "u_p", name: "Pedro", email: "pedro@langwatch.ai" },
          staffAccess: {
            principal: "LangWatch Support",
            reason: "fix the evaluator",
            approvedBy: { id: "u_o" },
            revokedBy: { id: "u_p" },
          },
        }),
      );

      expect(rendered.slice(-4)).toEqual([
        "LangWatch Support",
        "olivia@langwatch.ai",
        "pedro@langwatch.ai",
        "fix the evaluator",
      ]);
      expect(auditLogCsvRow(row()).slice(-4)).toEqual(["", "", "", ""]);
    });
  });

  describe("when the project row could not be resolved", () => {
    /** @scenario An exported report names a system-written row without inventing an actor */
    it("falls back to the project id so the column is never blank for a scoped row", () => {
      expect(auditLogCsvRow(row({ project: null }))[7]).toBe("proj-1");
    });

    /** @scenario PP30c The audit log names whose right it was, and every project of a look */
    it("names every project of a look over several", () => {
      const projects = [
        { id: "p-1", name: "Olive" },
        { id: "p-2", name: null },
      ];
      expect(auditLogCsvRow(row({ project: null, projectId: null, projects }))[7]).toBe(
        "Olive, A project no longer here",
      );
    });

    /** @scenario PP30c The audit log names whose right it was, and every project of a look */
    it("names the first 20 projects of a wide look, then says how many more", () => {
      const cellFor = (count: number) =>
        auditLogCsvRow(
          row({
            project: null,
            projectId: null,
            projects: Array.from({ length: count }, (_, at) => ({ id: `p-${at}`, name: `N${at}` })),
          }),
        )[7];

      expect(cellFor(32)).toMatch(/^N0, .*, N19, and 12 more$/);
      expect(cellFor(20)).toMatch(/, N19$/);
    });
  });
});

describe("given a report and the day it was taken", () => {
  describe("when the file is named", () => {
    /** @scenario An exported report carries the same columns the table shows */
    it("dates it so two exports never collide", () => {
      expect(auditLogFileName(Temporal.Instant.from("2026-03-04T23:59:00.000Z"))).toBe(
        "audit_logs_2026-03-04.csv",
      );
    });
  });

  describe("when the table is assembled", () => {
    /** @scenario An exported report carries the same columns the table shows */
    it("pairs the header with one row per entry", () => {
      const table = auditLogCsvTable([row(), row({ id: "audit-2" })]);

      expect(table.fields).toEqual([...AUDIT_LOG_CSV_FIELDS]);
      expect(table.data).toHaveLength(2);
    });
  });
});

describe("given a report holding a row whose details are hidden", () => {
  /** @scenario "PP45b The page and the CSV say why details are missing" */
  it("leaves the detail cells blank and says why in a last column", () => {
    const hidden = row({ id: "audit-2", after: null, detailsHidden: true });
    const table = auditLogCsvTable([row(), hidden]);
    const cell = (index: number, field: string) => table.data[index]![table.fields.indexOf(field)];

    expect(table.fields).toEqual([...AUDIT_LOG_CSV_FIELDS, "Details Hidden"]);
    expect(table.data.map((cells) => cells.length)).toEqual([19, 19]);
    expect(["Error", "Args", "Before", "After"].map((field) => cell(1, field))).toEqual([
      "",
      "",
      "",
      "",
    ]);
    expect([cell(0, "Details Hidden"), cell(1, "Details Hidden")]).toEqual([
      "",
      AUDIT_DETAILS_HIDDEN,
    ]);
  });
});

describe("given a filtered history longer than one batch", () => {
  describe("when the export plans its walk", () => {
    /** @scenario An export walks the whole filtered history, not just the first batch */
    it("asks for every offset after the first batch", () => {
      expect(auditLogExportOffsets({ totalCount: 12_000 })).toEqual([5000, 10_000]);
    });

    /**
     * The boundary the walk gets wrong if it is written as `<=`: a history of
     * exactly two batches would ask for a third, empty one.
     */
    /** @scenario An export walks the whole filtered history, not just the first batch */
    it("stops at the total rather than one batch past it", () => {
      expect(auditLogExportOffsets({ totalCount: 10_000 })).toEqual([5000]);
    });

    /** @scenario An export walks the whole filtered history, not just the first batch */
    it("asks for nothing more when the first batch already held everything", () => {
      expect(auditLogExportOffsets({ totalCount: 25 })).toEqual([]);
      expect(auditLogExportOffsets({ totalCount: 0 })).toEqual([]);
    });
  });
});
