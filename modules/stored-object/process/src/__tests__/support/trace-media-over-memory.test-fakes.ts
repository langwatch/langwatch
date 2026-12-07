/**
 * Stored Object's owner erasure over its memory repositories and object storage, for a peer's suite
 * that erases what its owners hold through `StoredObjectApi`.
 */
import { memoryObjectStorage } from "@langwatch/process-stores";
import type { StoredObjectApi, StoredObjectId } from "@langwatch/stored-object-contract";
import { Temporal } from "@langwatch/time";

import { MemoryStoredObjectOwnerLinkRepository } from "../../repositories/memory/memory.stored-object-owner-link.repository.ts";
import { MemoryStoredObjectRecordRepository } from "../../repositories/memory/memory.stored-object-record.repository.ts";
import { ObjectStorageStoredObjectBytesRepository } from "../../repositories/object-storage/object-storage.stored-object-bytes.repository.ts";
import { StoredObjectCleanupService } from "../../services/stored-object-cleanup.service.ts";
import { StoredObjectRetentionService } from "../../services/stored-object-retention.service.ts";

const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

export function traceMediaOverMemory() {
  const ownerLinks = MemoryStoredObjectOwnerLinkRepository.create();
  const records = MemoryStoredObjectRecordRepository.create([], ownerLinks);
  const storage = ObjectStorageStoredObjectBytesRepository.create({
    objectStorage: memoryObjectStorage(),
  });
  const fault = { refusedDeletes: 0 };
  const markDeletedIfUnheld = records.markDeletedIfUnheld.bind(records);
  records.markDeletedIfUnheld = async (query) => {
    if (fault.refusedDeletes > 0) {
      fault.refusedDeletes -= 1;
      throw new Error("the object store refused the delete");
    }
    return markDeletedIfUnheld(query);
  };
  const now = () => Temporal.Now.instant();
  const retention = StoredObjectRetentionService.create({
    records,
    ownerLinks,
    cleanup: StoredObjectCleanupService.create({
      records,
      ownerLinks,
      storage,
      deleteObject: () => Promise.reject(new Error("an owner erasure deletes no object by id")),
      now,
    }),
    now,
  });
  const storedObjects: Pick<StoredObjectApi, "deleteOwnerObjects"> = {
    deleteOwnerObjects: ({ projectId, ...owners }) =>
      retention.deleteOwnerObjects({ tenantId: projectId, ...owners }),
  };

  return {
    storedObjects,
    /** Makes the next deletes of an object's row throw, as an unreachable store does. */
    refuseDeletes: (count: number) => {
      fault.refusedDeletes = count;
    },
    /** Stores one picture, held by each of the traces. */
    async storePicture({
      projectId,
      objectId,
      traceIds,
    }: {
      projectId: string;
      objectId: string;
      traceIds: readonly [string, ...string[]];
    }): Promise<void> {
      const id = objectId as StoredObjectId;
      const at = now();
      const { address } = await storage.place({ projectId, objectId: id });
      const digest = await storage.write({
        projectId,
        address,
        body: new Blob([PICTURE]).stream(),
        byteLength: PICTURE.byteLength,
        mediaType: "image/png",
      });
      await records.upsert({
        tenantId: projectId,
        id,
        status: "available",
        purpose: "trace_content",
        ownerKind: "trace",
        ownerId: traceIds[0],
        filename: "image.png",
        sha256: digest.sha256,
        byteLength: PICTURE.byteLength,
        mediaType: "image/png",
        mediaTypeVerified: true,
        storage: address,
        generation: 1,
        audiences: ["traces:view"],
        expiresAt: null,
        availableAt: at,
        deletedAt: null,
        source: "canonical",
        legacyFingerprint: null,
        createdAt: at,
        updatedAt: at,
      });
      for (const ownerId of traceIds) {
        await ownerLinks.raise({
          tenantId: projectId,
          objectId: id,
          ownerKind: "trace",
          ownerId,
          retainUntil: null,
          createdAt: at,
          updatedAt: at,
        });
      }
    },
    /** Whether the picture's bytes are still in storage. */
    async holdsBytes({
      projectId,
      objectId,
    }: {
      projectId: string;
      objectId: string;
    }): Promise<boolean> {
      const id = objectId as StoredObjectId;
      const { address } = await storage.place({ projectId, objectId: id });
      return storage.exists({ projectId, address });
    },
  };
}

export type TraceMediaOverMemory = ReturnType<typeof traceMediaOverMemory>;
