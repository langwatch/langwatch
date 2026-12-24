/**
 * How a look inside a personal project becomes a row: when a repeat is the same look, who a
 * question asked further in belongs to, and what our own logs say when a row cannot be written.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { PersonalProjectLookNotRecordedError } from "@langwatch/authz-contract";
import { describe, expect, it, vi } from "vitest";

import { READ_AUDIT_WINDOW_MS } from "../../features/read-audit/services/authz-read-audit-window.service.ts";
import type { AuthzAuditRow } from "../../repositories/authz-audit-trail.repository.ts";
import { AuthzMemoryStore } from "../../repositories/memory/authz-memory.store.ts";
import { MemoryAuthzLookRecordRepository } from "../../repositories/memory/memory.authz-look-record.repository.ts";
import { MemoryAuthzReadRepository } from "../../repositories/memory/memory.authz-read.repository.ts";
import {
  AuthzPersonalProjectLookService,
  type PersonalProjectLookTaken,
} from "../authz-personal-project-look.service.ts";

const START = 1_000 * READ_AUDIT_WINDOW_MS;
const OLIVES = { type: "project", id: "project-olive", ownerUserId: "olive" } as const;
const MIAS = { type: "project", id: "project-mia", ownerUserId: "mia" } as const;

function recorder() {
  let nowMs = START;
  let failure: Error | null = null;
  let afterLookup = async () => {};
  const memory = AuthzMemoryStore.create();
  const rows: AuthzAuditRow[] = memory.auditLogs;
  const records = MemoryAuthzLookRecordRepository.create({ memory });
  const reads = MemoryAuthzReadRepository.create({ memory });
  const logger = { warn: vi.fn(), error: vi.fn() };
  /** One process's own service and clock, over the audit log they all write. */
  const startProcess = ({ aheadMs = 0 }: { aheadMs?: number } = {}) =>
    AuthzPersonalProjectLookService.create({
      records: {
        insertOnce: async (look) => {
          if (failure) throw failure;
          return records.insertOnce(look);
        },
      },
      reads: {
        findApiKeyName: async () => null,
        findNewestAuditRowAt: async (asked) => {
          const newest = await reads.findNewestAuditRowAt(asked);
          await afterLookup();
          return newest;
        },
      },
      now: () => nowMs + aheadMs,
      logger,
    });
  const service = startProcess();
  const look = (overrides: Partial<PersonalProjectLookTaken> = {}, asked = service) =>
    asked.record({
      principal: { type: "user", id: "adam" },
      keyOrigin: null,
      organizationId: "org-1",
      permission: "traces:view",
      isOpen: true,
      opened: [{ ...OLIVES, because: "admin" }],
      impersonatorId: null,
      ...overrides,
    });
  return {
    rows,
    logger,
    look,
    startProcess,
    advance: (ms: number) => {
      nowMs += ms;
    },
    fail: (error: Error | null) => {
      failure = error;
    },
    /** No look goes on until this many have looked for a row. */
    meetAfterLookup: (count: number) => {
      let arrived = 0;
      let open = () => {};
      const met = new Promise<void>((resolve) => {
        open = resolve;
      });
      afterLookup = async () => {
        arrived += 1;
        if (arrived >= count) open();
        await met;
      };
    },
  };
}

describe("given somebody has looked inside a personal project", () => {
  /** @scenario "PP18 One look writes one row" */
  it("writes one row for everything they ask within five minutes, and one more after", async () => {
    const { look, rows, advance } = recorder();

    await Promise.all([look(), look({ permission: "analytics:view" })]);
    advance(READ_AUDIT_WINDOW_MS - 1);
    await look();
    expect(rows).toHaveLength(1);

    advance(1);
    await look();
    expect(rows).toHaveLength(2);
  });

  /** @scenario "PP18 One look writes one row" */
  it("writes no second row from another process within five minutes, wherever they fall", async () => {
    const { look, rows, advance, startProcess } = recorder();
    const other = startProcess();
    advance(READ_AUDIT_WINDOW_MS - 1_000);

    await look();
    advance(2_000);
    await look({}, other);
    advance(READ_AUDIT_WINDOW_MS - 2_001);
    await look({}, other);
    expect(rows).toHaveLength(1);

    advance(1);
    await look({}, other);
    expect(rows).toHaveLength(2);
  });

  /** @scenario "PP18j Two processes recording one look at once write one row" */
  it("writes one row for two processes that find none, on either side of a slot", async () => {
    const { look, rows, advance, startProcess, meetAfterLookup } = recorder();
    const next = startProcess({ aheadMs: 1 });
    advance(READ_AUDIT_WINDOW_MS - 1);
    meetAfterLookup(2);

    await Promise.all([look(), look({}, next)]);

    expect(rows).toHaveLength(1);
  });

  /** @scenario "PP18j Two processes recording one look at once write one row" */
  it("finds the row of a process whose clock is already in the next slot", async () => {
    const { look, rows, advance, startProcess } = recorder();
    advance(READ_AUDIT_WINDOW_MS - 1);

    await look({}, startProcess({ aheadMs: 1 }));
    await look();

    expect(rows).toHaveLength(1);
  });

  /** @scenario "PP18f Another reason, or our staff, is a look of its own" */
  it("writes one row for each reason among the projects of a single read", async () => {
    const { look, rows } = recorder();

    await look({
      opened: [
        { ...OLIVES, because: "right" },
        { ...MIAS, because: "right" },
        { type: "project", id: "project-nobody", ownerUserId: null, because: "direct-grant" },
      ],
    });

    expect(rows.map(({ projectId, metadata }) => ({ projectId, metadata }))).toEqual([
      {
        projectId: undefined,
        metadata: {
          because: "right",
          permission: "traces:view",
          projectIds: [MIAS.id, OLIVES.id],
          ownerUserIds: ["mia", "olive"],
        },
      },
      {
        projectId: "project-nobody",
        metadata: {
          because: "direct-grant",
          permission: "traces:view",
          projectIds: ["project-nobody"],
          ownerUserIds: [],
        },
      },
    ]);
  });

  it("names a personal team that was opened as a team", async () => {
    const { look, rows } = recorder();

    await look({
      opened: [{ type: "team", id: "team-olive", ownerUserId: "olive", because: "admin" }],
    });

    expect(rows[0]?.projectId).toBeUndefined();
    expect(rows[0]?.metadata).toMatchObject({ projectIds: [], teamIds: ["team-olive"] });
  });

  /** @scenario "PP18f Another reason, or our staff, is a look of its own" */
  it("never counts a door's own look by staff as covered by the person's", async () => {
    const { look, rows } = recorder();

    await look();
    await look({ impersonatorId: "staff" });

    expect(rows.map(({ metadata }) => metadata.impersonatorId)).toEqual([undefined, "staff"]);
  });
});

describe("given a question asked behind a door that recorded who looked", () => {
  /** @scenario "PP18h A question behind the door belongs to the look its door recorded" */
  it("adds no row for the same person and project, a second longer than a window included", async () => {
    const { look, rows, advance } = recorder();

    await look({ impersonatorId: "staff" });
    await look({ impersonatorId: undefined });
    advance(READ_AUDIT_WINDOW_MS + 1_000);
    await look({ impersonatorId: undefined });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({ impersonatorId: "staff" });
  });

  /** @scenario "PP18h A question behind the door belongs to the look its door recorded" */
  it("adds a row for a project the door did not record", async () => {
    const { look, rows } = recorder();

    await look();
    await look({ impersonatorId: undefined, opened: [{ ...MIAS, because: "admin" }] });

    expect(rows.map(({ projectId }) => projectId)).toEqual([OLIVES.id, MIAS.id]);
  });
});

describe("given the row cannot be written", () => {
  const down = new Error("the audit log is down");

  /** @scenario "PP19b With overseer access on, an admin's look goes ahead without its row" */
  it("lets an admin look with overseer access on, and warns in our own logs each time", async () => {
    const { look, fail, logger, rows } = recorder();
    fail(down);

    await look();
    await look();

    expect(rows).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      {
        error: down,
        because: "admin",
        organizationId: "org-1",
        permission: "traces:view",
        projects: 1,
      },
      expect.any(String),
    );
  });

  /** @scenario "PP19 A look that cannot be recorded is refused" */
  it.each([
    { because: "right", isOpen: true },
    { because: "direct-grant", isOpen: false },
    { because: "own", isOpen: false, impersonatorId: "staff" },
  ] as const)(
    "refuses a look by $because where overseer access being on is $isOpen",
    async ({ because, ...asked }) => {
      const { look, fail, logger, rows } = recorder();
      const taken = { ...asked, opened: [{ ...OLIVES, because }] };
      fail(down);

      await expect(look(taken)).rejects.toBeInstanceOf(PersonalProjectLookNotRecordedError);
      expect(logger.error).toHaveBeenCalledTimes(1);

      fail(null);
      await look(taken);
      expect(rows).toHaveLength(1);
    },
  );
});
