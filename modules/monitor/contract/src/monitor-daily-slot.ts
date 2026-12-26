import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

const MINUTES_PER_DAY = 24 * 60;

/**
 * A project's stable minute of the day, 0 to 1439, from a sha256 of its id, so the projects'
 * scheduled work spreads over the day instead of starting together.
 */
export function dailySlotMinuteOf(projectId: string): number {
  const digest = sha256(utf8ToBytes(projectId));
  return new DataView(digest.buffer, digest.byteOffset).getUint32(0) % MINUTES_PER_DAY;
}
