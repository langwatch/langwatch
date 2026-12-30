/**
 * The address a customer's audit log shows for a staff agent: its network, never the machine.
 * The exact address stays in our own trail, where the IP pin is checked.
 */
import { isIPv4, isIPv6 } from "node:net";

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** The audit row's address field: an IPv4 address as its /24, an IPv6 one as its /48, else none. */
export function customerAuditAddress({ address }: { address: string | null }): {
  ipAddress?: string;
} {
  if (!address) return {};
  const v4 = IPV4_MAPPED.exec(address)?.[1] ?? address;
  if (isIPv4(v4)) return { ipAddress: `${v4.split(".").slice(0, 3).join(".")}.0/24` };
  if (!isIPv6(address)) return {};
  return { ipAddress: `${expandedHextets(address).slice(0, 3).join(":")}::/48` };
}

/** The eight hextets of an IPv6 address, `::` expanded and a trailing IPv4 part folded in. */
function expandedHextets(address: string): string[] {
  const unzoned = address.split("%")[0] ?? address;
  const [head = "", tail] = unzoned.split("::");
  const groupsOf = (part: string) => (part ? part.split(":").flatMap(hextetsOf) : []);
  const front = groupsOf(head);
  const back = tail === undefined ? [] : groupsOf(tail);
  const zeros = Array.from({ length: 8 - front.length - back.length }, () => "0");
  return [...front, ...zeros, ...back].map((group) => group.toLowerCase().replace(/^0+(?=.)/, ""));
}

/** One group, or the two a dotted IPv4 tail stands for. */
function hextetsOf(group: string): string[] {
  if (!group.includes(".")) return [group];
  const [a = 0, b = 0, c = 0, d = 0] = group.split(".").map(Number);
  return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
}
