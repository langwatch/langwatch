import { isIP } from "node:net";

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/**
 * The rate-limit bucket an address counts in. IPv4 counts per address; IPv6 counts per /64,
 * since one host is routinely handed a whole /64 and could rotate addresses inside it. An
 * IPv4-mapped IPv6 address counts as its IPv4 address. Anything unparsable is kept as given.
 */
export function callerAddressBucket(address: string): string {
  const bare = address
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  const mapped = IPV4_MAPPED.exec(bare);
  if (mapped?.[1] !== undefined && isIP(mapped[1]) === 4) return mapped[1];
  if (isIP(bare) !== 6) return isIP(bare) === 4 ? bare : address;

  const hextets = ipv6Groups(bare);
  if (hextets.length !== 8) return address;
  return `${hextets
    .slice(0, 4)
    .map((part) => part.toString(16))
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
