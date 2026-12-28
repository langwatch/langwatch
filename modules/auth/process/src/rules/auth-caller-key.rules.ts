import { throttleAddressOf } from "./throttle-address.rules.ts";

/**
 * The rate-limit bucket a legacy token check is counted in: the address the door resolved for
 * the request (an IPv6 caller by its /64), never a forwarding header. An unresolved caller
 * shares the one unknown bucket.
 */
export function callerKeyOf(callerAddress: string | null): string {
  return `ip:${throttleAddressOf(callerAddress)}`;
}
