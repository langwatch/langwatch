import { isIP } from "node:net";

/**
 * The rate-limit bucket an address counts in. IPv4 counts per address; IPv6 counts per /64,
 * since one host can rotate addresses inside its /64. IPv4-mapped IPv6 (::ffff:0:0/96, dotted
 * or hex) counts as its IPv4 address; anything unparsable is kept as given.
 */
export function callerAddressBucket(address: string): string {
  const bare = address
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  const version = isIP(bare);
  if (version === 4) return bare;
  if (version !== 6) return address;

  const groups = ipv6Groups(bare);
  if (groups.length !== 8) return address;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high = 0, low = 0] = groups.slice(6);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

/** The 16-bit groups of an IPv6 address with `::` expanded; eight for a valid address. */
function ipv6Groups(address: string): number[] {
  const [head = "", tail] = address.split("::");
  const toGroups = (part: string): number[] => {
    if (part === "") return [];
    return part.split(":").flatMap((group) => {
      if (!group.includes(".")) return [Number.parseInt(group, 16)];
      const [a = 0, b = 0, c = 0, d = 0] = group.split(".").map(Number);
      return [(a << 8) | b, (c << 8) | d];
    });
  };
  const front = toGroups(head);
  if (tail === undefined) return front;
  const back = toGroups(tail);
  const missing = Math.max(0, 8 - front.length - back.length);
  return [...front, ...Array.from({ length: missing }, () => 0), ...back];
}
