/**
 * @vitest-environment node
 * Erasing what named owners hold (ADR-217), over the memory backends.
 * @see modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import {
  PROJECT,
  dayOf,
  retentionFixture as fixture,
} from "./support/stored-object-retention.support.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 4, 5, 6]);

async function erasedTraceWithSharedImage() {
  const f = fixture();
  const own = await f.store({ ownerId: "erased", bytes: PNG });
  const shared = await f.store({ ownerId: "erased", bytes: JPEG, mediaType: "image/jpeg" });
  await f.store({ ownerId: "kept", bytes: JPEG, mediaType: "image/jpeg" });
  f.clock.now = dayOf(2);
  return { f, own: own.reference, shared: shared.reference };
}

describe("StoredObjectRetentionService.deleteOwnerObjects", () => {
  describe("given an erased trace holding one image alone and one another trace also holds", () => {
    /** @scenario "Deleting forever also erases the traces' stored media" */
    it("deletes the image only that trace held, with its bytes, and keeps the shared one", async () => {
      const { f, own, shared } = await erasedTraceWithSharedImage();

      const result = await f.sweeper.deleteOwnerObjects({
        tenantId: PROJECT,
        ownerKind: "trace",
        ownerIds: ["erased"],
      });

      expect(result).toEqual({ deletedObjects: 1 });
      expect(await f.rowOf(own.id)).toMatchObject({ status: "deleted", storage: null });
      expect(await f.linksOf(own.id)).toEqual([]);
      expect(await f.rowOf(shared.id)).toMatchObject({ status: "available" });
      expect((await f.linksOf(shared.id)).map((link) => link.ownerId)).toEqual(["kept"]);
    });

    /** @scenario "Deleting forever also erases the traces' stored media" */
    it("changes nothing more when the erasure runs again", async () => {
      const { f, own, shared } = await erasedTraceWithSharedImage();
      const erase = () =>
        f.sweeper.deleteOwnerObjects({
          tenantId: PROJECT,
          ownerKind: "trace",
          ownerIds: ["erased"],
        });
      await erase();

      await expect(erase()).resolves.toEqual({ deletedObjects: 0 });

      expect(await f.rowOf(own.id)).toMatchObject({ status: "deleted" });
      expect(await f.rowOf(shared.id)).toMatchObject({ status: "available" });
    });
  });

  describe("given an image whose delete fails", () => {
    /** @scenario "A failed erasure is retried and never reported done" */
    it("throws so the caller retries, and deletes it on the retry", async () => {
      const { f, own } = await erasedTraceWithSharedImage();
      f.sweepPages.refuseObject = own.id;
      const erase = () =>
        f.sweeper.deleteOwnerObjects({
          tenantId: PROJECT,
          ownerKind: "trace",
          ownerIds: ["erased"],
        });

      await expect(erase()).rejects.toThrow(AggregateError);
      f.sweepPages.refuseObject = undefined;

      await expect(erase()).resolves.toEqual({ deletedObjects: 1 });
      expect(await f.rowOf(own.id)).toMatchObject({ status: "deleted" });
    });
  });
});
