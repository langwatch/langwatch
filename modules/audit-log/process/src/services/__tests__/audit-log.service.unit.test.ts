/**
 * What an audit entry is allowed to carry. `args` can be megabytes, and an
 * audit row writes on every privileged action, so unbounded is a large
 * write on the busiest path there is. Narrows in steps, not a byte cutoff.
 */

import { describe, expect, it, vi } from "vitest";

import type { AuditLogRepository } from "../../repositories/audit-log.repository.ts";
import { AuditLogService } from "../audit-log.service.ts";

const command = (args?: unknown) => ({
  organizationId: "organization-1",
  userId: "user-1",
  action: "project.delete",
  ...(args === undefined ? {} : { args }),
});

function serviceWith(maxArgsBytes?: number) {
  const create = vi.fn<AuditLogRepository["create"]>(async () => ({ id: "audit", occurredAt: 0 }));
  const findByTargetKind = vi.fn<AuditLogRepository["findByTargetKind"]>(async () => []);
  const repository: AuditLogRepository = {
    create,
    createOnce: async ({ idempotencyKey, occurredAt }) => ({ id: idempotencyKey, occurredAt }),
    hasRecordedSince: async () => false,
    findEntityHistory: async () => {
      throw new Error("this suite reads no history back");
    },
    findByTargetKind,
    findForOrganization: async () => [],
  };
  const service = AuditLogService.create({
    repository,
    maxArgsBytes: maxArgsBytes ?? 4 * 1024,
  });

  return { create, findByTargetKind, service };
}

/** The `args` the repository was actually asked to store. */
const storedArgs = async (args: unknown, maxArgsBytes?: number) => {
  const { create, service } = serviceWith(maxArgsBytes);
  await service.record(command(args) as never);

  return create.mock.calls[0]?.[0]?.args;
};

describe("AuditLogService.record", () => {
  describe("given args that fit", () => {
    /** @scenario "A valid audit command is persisted" */
    it("stores them exactly as they were", async () => {
      const args = { projectId: "project-1", reason: "cleanup" };

      await expect(storedArgs(args)).resolves.toEqual(args);
    });

    it("stores nothing when the call carried no args", async () => {
      await expect(storedArgs(undefined)).resolves.toBeUndefined();
    });
  });

  describe("given text the store cannot hold", () => {
    /** @scenario "An entry holding text the store cannot hold is still recorded" */
    it("stores the entry with each such character replaced", async () => {
      const { create, service } = serviceWith();

      await service.record({
        action: "invite.acceptInvite",
        userId: "user-1",
        organizationId: "organization\0",
        args: { inviteCode: "code\0", nested: [{ "key\0": "half \ud800" }] },
      });

      expect(create.mock.calls[0]?.[0]).toMatchObject({
        organizationId: "organization\uFFFD",
        args: { inviteCode: "code\uFFFD", nested: [{ "key\uFFFD": "half \uFFFD" }] },
      });
    });

    it("keeps both arguments whose names read the same once replaced", async () => {
      await expect(storedArgs({ "key\0": "first", "key\uFFFD": "second" })).resolves.toEqual({
        "key\uFFFD": "first",
        "key\uFFFD2": "second",
      });
      await expect(
        storedArgs({ "key\uFFFD2": "first", "key\0": "second", "key\uFFFD": "third" }),
      ).resolves.toEqual({
        "key\uFFFD2": "first",
        "key\uFFFD": "second",
        "key\uFFFD3": "third",
      });
    });

    it("keeps thousands of names that read the same without holding the process", async () => {
      const half = (offset: number) => String.fromCharCode(0xd800 + offset);
      const args = Object.fromEntries(
        Array.from({ length: 4000 }, (_, at) => [
          half(at % 1024) + half(Math.floor(at / 1024)),
          at,
        ]),
      );
      const startedAt = performance.now();
      const stored = await storedArgs(args, 1_000_000);

      expect(performance.now() - startedAt).toBeLessThan(5000);
      expect(Object.values(stored as object)).toEqual(Object.values(args));
    });

    it("leaves no half of a surrogate pair where a long text is cut", async () => {
      const stored = (await storedArgs(
        { note: `${"x".repeat(1023)}😀${"x".repeat(5000)}` },
        1100,
      )) as {
        note: string;
      };

      expect(stored.note).toBe(`${"x".repeat(1023)}\uFFFD...`);
    });
  });

  describe("given args over the cap", () => {
    it("stores a smaller version of them", async () => {
      const stored = await storedArgs({ note: "x".repeat(5000) }, 1024);

      expect(JSON.stringify(stored).length).toBeLessThanOrEqual(1024);
    });

    it("keeps the shape, so the entry still says what the call was about", async () => {
      // A prefix of the JSON would be unreadable. The keys survive; only the
      // strings under them get shorter.
      const stored = (await storedArgs(
        { projectId: "project-1", note: "x".repeat(5000) },
        1024,
      )) as Record<string, string>;

      expect(Object.keys(stored)).toEqual(["projectId", "note"]);
      expect(stored.projectId).toBe("project-1");
      expect(stored.note?.endsWith("...")).toBe(true);
    });

    it("shortens strings nested in arrays and objects too", async () => {
      const stored = (await storedArgs({ items: [{ note: "y".repeat(5000) }] }, 1024)) as {
        items: { note: string }[];
      };

      expect(stored.items[0]?.note.endsWith("...")).toBe(true);
      expect(JSON.stringify(stored).length).toBeLessThanOrEqual(1024);
    });

    it("gives up and says so when no step is small enough", async () => {
      // A thousand keys cannot be shortened by shortening strings, so the
      // entry records that it dropped them rather than storing the lot.
      const wide = Object.fromEntries(
        Array.from({ length: 1000 }, (_, index) => [`key-${index}`, index]),
      );

      await expect(storedArgs(wide, 128)).resolves.toEqual({ "...": "[truncated]" });
    });
  });

  describe("given no explicit cap", () => {
    it("bounds args nobody sized, at four kilobytes", async () => {
      const stored = await storedArgs({ note: "z".repeat(50_000) });

      expect(JSON.stringify(stored).length).toBeLessThanOrEqual(4 * 1024);
    });

    it("bounds non-ASCII args by their UTF-8 bytes", async () => {
      const stored = await storedArgs({ note: "\u6C49".repeat(2000) });

      expect(Buffer.byteLength(JSON.stringify(stored), "utf8")).toBeLessThanOrEqual(4 * 1024);
    });

    it("bounds emoji args by their UTF-8 bytes without escaping half a pair", async () => {
      const stored = await storedArgs({ note: "\u{1F600}".repeat(2000) });

      expect(Buffer.byteLength(JSON.stringify(stored), "utf8")).toBeLessThanOrEqual(4 * 1024);
      expect(JSON.stringify(stored).includes("\\ud")).toBe(false);
    });

    it("keeps a shortened entry when a narrowing cut lands inside a surrogate pair", async () => {
      const stored = await storedArgs({ note: `x${"\u{1F600}".repeat(2000)}` }, 1100);

      expect(stored).not.toEqual({ "...": "[truncated]" });
      expect(Buffer.byteLength(JSON.stringify(stored), "utf8")).toBeLessThanOrEqual(1100);
      expect(JSON.stringify(stored).includes("\\ud")).toBe(false);
    });
  });
});

describe("given a trail read by target kind", () => {
  describe("when the target kind is empty or the limit is not a positive whole number", () => {
    /** @scenario "A trail read with an empty target kind or a non-positive limit is refused" */
    it.each([
      { targetKind: "", limit: 10 },
      { targetKind: "scheduled_job", limit: 0 },
      { targetKind: "scheduled_job", limit: 2.5 },
    ])("refuses $targetKind/$limit before the repository is asked", async (input) => {
      const { findByTargetKind, service } = serviceWith();

      await expect(service.findByTargetKind(input)).rejects.toMatchObject({ name: "ZodError" });
      expect(findByTargetKind).not.toHaveBeenCalled();
    });
  });
});
