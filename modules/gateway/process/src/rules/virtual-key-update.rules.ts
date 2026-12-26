/** Whether an update may be applied to the virtual key as it is now. */
import {
  type GatewayVirtualKeyRecord,
  VirtualKeyChangedError,
  VirtualKeyRevokedError,
} from "@langwatch/gateway-contract";

/**
 * @throws VirtualKeyChangedError when the key is no longer at `seenRevision`. Asked first: revoking
 * a key moves its revision too.
 * @throws VirtualKeyRevokedError when the key is revoked.
 */
export function assertVirtualKeyUpdatable({
  key,
  seenRevision,
}: {
  key: Pick<GatewayVirtualKeyRecord, "revision" | "status">;
  seenRevision: string | undefined;
}): void {
  if (seenRevision !== undefined && key.revision.toString() !== seenRevision) {
    throw new VirtualKeyChangedError();
  }
  if (key.status === "REVOKED") {
    throw new VirtualKeyRevokedError("Cannot update a revoked virtual key");
  }
}
