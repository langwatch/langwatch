/**
 * Who dialled the public port, handed by the liveness thread to the listener behind it. Without
 * it that listener's peer is the thread, on loopback, for every caller.
 * Spec: specs/security/trusted-client-address.feature
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/** Carries `<secret> <address>` over loopback; a caller's own copy never passes the thread. */
export const DOOR_PEER_HEADER = "x-langwatch-door-peer";
/** Room for that header on the listener behind, so what the thread accepts fits there too. */
export const DOOR_PEER_HEADER_ROOM = 1024;

export class DoorPeer {
  static create(): DoorPeer {
    return new DoorPeer(randomBytes(32).toString("base64url"));
  }

  /** Known to this process and its thread only, so nobody else can name a peer. */
  private constructor(readonly secret: string) {}

  /**
   * Makes the request's socket answer with the peer the thread saw, for every reader of
   * `remoteAddress`. The thread opens one connection per request, so no other caller shares it.
   * The header is removed either way; without the secret the socket's own address stands.
   */
  restore(request: IncomingMessage): void {
    const value = request.headers[DOOR_PEER_HEADER];
    if (value === void 0) return;
    delete request.headers[DOOR_PEER_HEADER];
    removeRawHeader({ request, name: DOOR_PEER_HEADER });

    const [secret = "", address = ""] = String(value).split(" ");
    if (!this.matches(secret)) return;
    // A caller already gone has no address: unknown, never the thread's loopback.
    Object.defineProperty(request.socket, "remoteAddress", {
      value: address === "" ? void 0 : address,
      configurable: true,
    });
  }

  private matches(secret: string): boolean {
    const given = Buffer.from(secret);
    const expected = Buffer.from(this.secret);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}

function removeRawHeader({ request, name }: { request: IncomingMessage; name: string }): void {
  const { rawHeaders } = request;
  for (let index = rawHeaders.length - 2; index >= 0; index -= 2) {
    if (rawHeaders[index]?.toLowerCase() === name) rawHeaders.splice(index, 2);
  }
}
