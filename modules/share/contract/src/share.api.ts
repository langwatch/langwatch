import type { PinnedTrace, PinTraceInput } from "@langwatch/data-retention-contract";
import { moduleApi } from "@langwatch/module";

import type {
  CreateShareInput,
  ResolveShareInput,
  RevokeShareInput,
  ShareLink,
  ShareProjectScope,
  ShareResourceInput,
  SharedPayloadCacheInput,
  SharePictureAddressesInput,
  ShareWithProject,
  TracePinInput,
} from "./share.ts";

/**
 * Every share-link operation, plus the retention pin an active link holds. A
 * pin is retention state, but a trace unpinned under a live link cannot be
 * redeemed, so share is the door that guards it.
 */
export interface ShareApi {
  listForResource(input: ShareResourceInput): Promise<ShareLink[]>;
  resolveForViewer(input: ResolveShareInput): Promise<ShareWithProject>;
  /** Refused in a personal project unless `userId` is its owner's (ADR-272). */
  createShare(input: CreateShareInput): Promise<ShareLink>;
  revokeById(input: RevokeShareInput): Promise<void>;
  unshare(input: ShareResourceInput): Promise<void>;
  /** How many trace links the project holds, asked before sharing is switched off. */
  countTraceShares(input: ShareProjectScope): Promise<number>;
  revokeAllTraceShares(projectId: string): Promise<void>;
  /** In a closed personal project `by` must be able to see inside (ADR-272). */
  pinTrace(input: PinTraceInput, by: { id: string }): Promise<PinnedTrace>;
  /** Held to the same as pinning. */
  unpinTrace(input: TracePinInput, by: { id: string }): Promise<void>;
  findTracePin(input: TracePinInput): Promise<PinnedTrace | null>;
  listTracePins(input: ShareProjectScope): Promise<PinnedTrace[]>;
  /** Where share serves each outside picture while the link is live; nothing once it is not. */
  getPictureAddresses(input: SharePictureAddressesInput): Promise<Record<string, string>>;
  findCachedPayload(input: SharedPayloadCacheInput): Promise<unknown>;
  cachePayload(input: SharedPayloadCacheInput & { payload: unknown }): Promise<void>;
}

export const ShareApi = moduleApi<ShareApi>()("share");
