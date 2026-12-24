import { moduleApi } from "@langwatch/module";

import type { StoredObjectDeliveryAudience } from "./audiences.ts";
import type { StoredObjectId, StoredObjectProjectId } from "./ids.ts";
import type {
  StoredObjectMetadata,
  StoredObjectProvenance,
  StoredObjectStorageUsage,
} from "./metadata.ts";
import type { StoredObjectReference } from "./references.ts";
import type { StoredObjectStorageDestination } from "./storage-uri.ts";
import type {
  ImageProxySealOwner,
  ImageProxySealsInput,
  ImageProxyUrls,
  SignedImageProxyRequest,
} from "./stored-object-file-route.ts";
import type {
  StoredObjectsDeleteInput,
  StoredObjectsDeleteOutput,
  StoredObjectsGetInput,
  StoredObjectsGetOutput,
} from "./stored-object.commands.ts";
import type {
  StoredObjectHead,
  StoredObjectReadUrl,
  StoredObjectReadUrlInput,
} from "./stored-object.trpc.ts";
import type {
  StoredObjectsConfirmUploadInput,
  StoredObjectsCreateUploadInput,
  StoredObjectsCreateUploadOutput,
} from "./uploads.ts";

export type StoredObjectByteStream = AsyncIterable<Uint8Array>;
export type StoredObjectByteSource = Uint8Array | StoredObjectByteStream;

export interface StoreStoredObjectFromBytesInput extends StoredObjectProvenance {
  projectId: StoredObjectProjectId;
  filename: string;
  mediaType: string;
  audience: StoredObjectDeliveryAudience;
  bytes: StoredObjectByteSource;
  /**
   * The limit the owning module answers for this caller, in place of the
   * general in-process ceiling; never above the purpose's own ceiling.
   */
  maxBytes?: number;
  /**
   * How long the owner keeps its data in the purpose's retention category, 0 for indefinite.
   * Required when the purpose declares one (ADR-002 §3): the caller asks data-retention.
   */
  retentionDays?: number;
  /**
   * When the owner's retention started, in epoch ms (a span's start time for trace media); the
   * link runs `retentionDays` from it, never from later than now. Absent: from now.
   */
  retainFromMs?: number;
}

export interface StoreStoredObjectFromBytesResult {
  reference: StoredObjectReference;
  isDuplicate: boolean;
}

export interface ReadStoredObjectResult {
  metadata: StoredObjectMetadata;
  bytes: StoredObjectByteStream;
}

/**
 * `maxBytes` is the limit the owning module answers for this caller, in place
 * of the purpose's default and never above the purpose's ceiling. Only a peer
 * module names it: the wire schema is strict and does not carry it.
 */
export type CreateStoredObjectUploadInput = StoredObjectsCreateUploadInput & {
  maxBytes?: number;
};

export type ConfirmStoredObjectUploadInput = StoredObjectsConfirmUploadInput;

export type DeleteStoredObjectInput = StoredObjectsDeleteInput;

/** A web stream's reader side, the shape the REST runtime hands a raw request body over in. */
export interface StoredObjectUploadBody {
  getReader(): {
    read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>;
    releaseLock(): void;
  };
}

/** The hidden local route's body, streamed to storage once its seal checks out (ADR-158 §4). */
export interface WriteStoredObjectUploadInput {
  objectId: StoredObjectId;
  signature: string;
  contentLength: number | undefined;
  body: StoredObjectUploadBody | null;
}

/**
 * The row the byte surface builds its response from. `purpose` and `owner_kind`
 * are gates rather than description: the file door picks its permission from
 * the purpose, and the avatar door refuses every other owner kind.
 */
export interface StoredObjectFileRow {
  id: string;
  purpose: string;
  owner_kind: string;
  media_type: string;
  size_bytes: number;
}

/** What a byte read answers with when the row exists but the blob may not. */
export type StoredObjectFileRead =
  | { row: StoredObjectFileRow; stream: StoredObjectByteStream }
  | { row: StoredObjectFileRow; status: "missing" };

/** One object's bytes as a signed read serves them: safe media type, length and headers. */
export interface StoredObjectSignedContent {
  stream: StoredObjectByteStream;
  mediaType: string;
  byteLength: number;
  headers: Readonly<Record<string, string>>;
}

export interface DeleteProjectStoredObjectsResult {
  projectId: StoredObjectProjectId;
  deletedObjectCount: number;
  deletedByteLength: number;
  status: "completed";
}

/** Objects of a retained purpose stored before owner links, to link to the owner on their row. */
export interface LinkUnownedStoredObjectsInput {
  projectId: StoredObjectProjectId;
  purpose: string;
  /** The owner's retention in the purpose's category, counted from creation; 0 for indefinite. */
  retentionDays: number;
}

export interface LinkUnownedStoredObjectsResult {
  scanned: number;
  linked: number;
}

/** Whoever asks: the key a request came in on, a person by `ownerUserId` alone, or an old project
 *  key, which names nobody. */
export type StoredObjectRequester = Readonly<{
  apiKeyId: string | null;
  ownerUserId: string | null;
}>;

/** The complete process capability exposed by the stored-object feature. */
export interface StoredObjectApi {
  storeFromBytes(input: StoreStoredObjectFromBytesInput): Promise<StoreStoredObjectFromBytesResult>;
  /**
   * Asked before a file is put in or taken out through a route whose own permission only runs the
   * project: in a closed personal project the requester must be able to see inside too (ADR-272).
   */
  authorizeContentWrite(input: {
    projectId: string;
    requester: StoredObjectRequester;
  }): Promise<void>;
  createUpload(input: CreateStoredObjectUploadInput): Promise<StoredObjectsCreateUploadOutput>;
  confirmUpload(input: ConfirmStoredObjectUploadInput): Promise<StoredObjectReference>;
  /** Internal: called only by the hidden local signed route. */
  writeUpload(input: WriteStoredObjectUploadInput): Promise<void>;
  getMetadata(input: {
    projectId: StoredObjectProjectId;
    id: StoredObjectId;
  }): Promise<StoredObjectMetadata>;
  getById(input: {
    projectId: StoredObjectProjectId;
    id: StoredObjectId;
  }): Promise<ReadStoredObjectResult>;
  resolveDelivery(input: StoredObjectsGetInput): Promise<StoredObjectsGetOutput>;
  delete(input: DeleteStoredObjectInput): Promise<StoredObjectsDeleteOutput>;
  getStorageUsageByProject(input: {
    projectId: StoredObjectProjectId;
    purpose?: string;
  }): Promise<StoredObjectStorageUsage>;
  deleteOwnedBy(input: {
    projectId: StoredObjectProjectId;
  }): Promise<DeleteProjectStoredObjectsResult>;
  /**
   * Erases what these owners hold (ADR-217): ends their links, deletes each object no other owner
   * holds. Safe to repeat; throws when an object could not be deleted, so the caller retries.
   */
  deleteOwnerObjects(input: {
    projectId: StoredObjectProjectId;
    ownerKind: string;
    ownerIds: readonly string[];
  }): Promise<{ deletedObjects: number }>;
  /** The owner's upgrade step: links objects stored before owner links (ADR-002 Consequences). */
  linkUnownedObjects(input: LinkUnownedStoredObjectsInput): Promise<LinkUnownedStoredObjectsResult>;
  /**
   * Holds `by` to the permission the object's purpose names; the transport
   * admits any file viewer first.
   */
  headById(
    input: { projectId: string; id: string },
    by: Readonly<{ id: string }>,
  ): Promise<StoredObjectHead>;
  /**
   * A signed read URL for `by`, held to any file-view permission by the
   * transport and to the object's purpose permission here.
   */
  getReadUrl(
    input: StoredObjectReadUrlInput,
    by: Readonly<{ id: string }>,
  ): Promise<StoredObjectReadUrl>;
  /**
   * A signed read URL for a peer that gates its own readers, minted only when
   * the object carries the purpose and owner kind named; not found otherwise.
   */
  getReadUrlForPurpose(input: {
    projectId: string;
    id: string;
    purpose: string;
    ownerKind: string;
  }): Promise<StoredObjectReadUrl>;
  /** Internal: called only by the signed read route. The signature is the credential. */
  getSignedContent(input: {
    objectId: string;
    signature: string;
  }): Promise<StoredObjectSignedContent>;
  /**
   * For share: a seal per outside web address, naming that address, link and project. Each
   * lapses within the hour and never after `notAfter`. Share serves the picture route.
   */
  sealImageProxyAddresses(input: ImageProxySealsInput): Promise<ImageProxyUrls>;
  /**
   * The link and project a seal names, counting the ask per link and caller first, so share's
   * liveness read stays behind the limit. 401 if it does not open or has lapsed, 429 past it.
   */
  openImageProxySeal(
    input: SignedImageProxyRequest & { callerAddress: string | null },
  ): Promise<ImageProxySealOwner>;
  /**
   * The outside picture a seal names, fetched behind the fence. It neither counts nor asks
   * whether the link is live: call it only after `openImageProxySeal` and share's liveness check.
   */
  proxySignedImage(input: SignedImageProxyRequest): Promise<Response>;
  /** Throws `StoredObjectNotFoundError` when the project holds no such row. */
  readById(input: { projectId: string; id: string }): Promise<StoredObjectFileRead>;
  /** Throws `StoredObjectNotFoundError` when no instance holds the id. */
  resolveOwner(input: { id: string }): Promise<{ projectId: string }>;
  /** Where this project's objects are written, for the checkup. */
  getStorageDestination(input: {
    projectId: StoredObjectProjectId;
  }): Promise<StoredObjectStorageDestination>;
  /** Writes a small object where the project's objects go, then removes it; throws on refusal. */
  probeStorage(input: { projectId: StoredObjectProjectId }): Promise<void>;
}

export const StoredObjectApi = moduleApi<StoredObjectApi>()("stored-object");
