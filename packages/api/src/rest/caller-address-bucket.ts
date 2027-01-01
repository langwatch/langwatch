import { isIPv4, isIPv6 } from "node:net";

/**
 * The caller a front-door budget counts: IPv4 as it is, IPv6 by its /64, since one subscriber
 * or cloud machine holds a whole /64. An IPv4-mapped IPv6 address counts as its IPv4.
 * Spec: specs/auth/rate-limiting.feature
 */
export function callerAddressBucket(address: string | null): string {
  if (address === null) return "unknown";
  const bare = address.trim().replace(/^\[|\]$/g, "");
  if (isIPv4(bare)) return bare;

  const unzoned = bare.split("%")[0] ?? bare;
  if (!isIPv6(unzoned)) return bare.toLowerCase();

  const groups = expandIpv6(unzoned.toLowerCase());
  if (isIpv4Mapped(groups)) return ipv4OfMapped(groups);
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** Eight four-digit groups; a trailing dotted IPv4 becomes the last two. */
function expandIpv6(address: string): string[] {
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  const hex = dotted ? address.slice(0, -dotted.length) + ipv4AsGroups(dotted) : address;
  const [head = "", tail] = hex.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const middle = tail === undefined ? [] : Array<string>(8 - front.length - back.length).fill("0");

  return [...front, ...middle, ...back].map((group) => group.padStart(4, "0"));
}

function ipv4AsGroups(dotted: string): string {
  const [a = 0, b = 0, c = 0, d = 0] = dotted.split(".").map(Number);
  return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

function isIpv4Mapped(groups: string[]): boolean {
  return groups.slice(0, 5).every((group) => group === "0000") && groups[5] === "ffff";
}

function ipv4OfMapped(groups: string[]): string {
  const high = Number.parseInt(groups[6] ?? "0", 16);
  const low = Number.parseInt(groups[7] ?? "0", 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}
